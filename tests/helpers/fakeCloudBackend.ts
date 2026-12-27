/**
 * In-memory stand-in for the parts of Supabase that Cloud Storage talks to: the tables with their storage quota,
 * the encrypted media bucket, the purge function and the functions that save and delete chats. Encryption and IndexedDB
 * stay real in the tests that use it. What the database functions do is tested against Postgres in the backend's
 * repository; here they keep to the same contract.
 */
import { legacyMessageId } from "../../src/utils/messageIds";

type Row = Record<string, unknown>;
type RpcResult = { data: unknown; error: { message: string; code?: string } | null };
type Operation = "select" | "insert" | "upsert" | "update" | "rpc";

export interface FakeRequest {
	/** The function's name for an rpc. */
	table: string;
	operation: Operation;
	rows: Row[];
	filters: Record<string, unknown>;
}

const PRIMARY_KEYS: Record<string, string[]> = {
	user_sync_preferences: ["user_id"],
	user_sync_quotas: ["user_id"],
	user_synced_settings: ["user_id"],
	user_synced_chats: ["user_id", "id"],
	user_synced_personas: ["user_id", "id"],
	user_synced_messages: ["user_id", "chat_id", "message_index"],
	user_synced_chat_messages: ["user_id", "chat_id", "id"]
};
const DATA_TABLES = [
	"user_synced_chats",
	"user_synced_messages",
	"user_synced_chat_messages",
	"user_synced_personas",
	"user_synced_settings"
] as const;

export const FAKE_USER_ID = "00000000-0000-4000-8000-000000000001";

function hexByteLength(value: unknown): number {
	return typeof value === "string" ? (value.length - 2) / 2 : 0;
}

export function createFakeCloudBackend() {
	const state = {
		tables: new Map<string, Row[]>(),
		blobs: new Map<string, Blob>(),
		quotaBytes: 5 * 1024 ** 3,
		requests: [] as FakeRequest[],
		purgeCount: 0,
		/** Without a plan the library can only be read, and only while it is on and the grace period lasts. */
		plan: "active" as "active" | "grace period" | "ended",
		/** Return an error to make a request fail, as the database or the network would. */
		failRequest: (_request: FakeRequest): { message: string } | null => null,
		failDownload: false
	};

	const rowsOf = (table: string): Row[] => {
		if (!state.tables.has(table)) state.tables.set(table, []);
		return state.tables.get(table)!;
	};
	const findChat = (id: unknown) => rowsOf("user_synced_chats").find((row) => row.id === id);
	const canRead = (): boolean =>
		state.plan === "active" ||
		(state.plan === "grace period" && !!rowsOf("user_sync_preferences")[0]?.sync_enabled);

	const usedBytes = (): number => {
		let total = 0;
		for (const table of DATA_TABLES) {
			for (const row of rowsOf(table)) {
				const isKeptCopy = table === "user_synced_messages" && findChat(row.chat_id)?.message_format === 3;
				if (!row.deleted && !isKeptCopy) total += hexByteLength(row.encrypted_data) + hexByteLength(row.iv);
			}
		}
		for (const blob of state.blobs.values()) total += blob.size;
		return total;
	};

	function write(table: string, operation: Operation, incoming: Row[]): { message: string } | null {
		const keys = PRIMARY_KEYS[table];
		const before = structuredClone(rowsOf(table));
		for (const row of incoming) {
			const existing = rowsOf(table).find((candidate) => keys.every((key) => candidate[key] === row[key]));
			if (existing && operation === "insert") return { message: "duplicate key value" };
			if (existing) Object.assign(existing, row);
			else {
				const defaults = table === "user_synced_chats" ? { message_format: 2 } : {};
				rowsOf(table).push({ created_at: new Date().toISOString(), ...defaults, ...row });
			}
		}
		if (DATA_TABLES.some((name) => name === table) && usedBytes() > state.quotaBytes) {
			state.tables.set(table, before);
			return { message: `Storage quota exceeded (> ${state.quotaBytes} bytes)` };
		}
		if (table === "user_sync_preferences" && rowsOf("user_sync_quotas").length === 0) {
			// The database creates the quota row when the preferences row first appears.
			rowsOf("user_sync_quotas").push({ user_id: FAKE_USER_ID });
		}
		return null;
	}

	function from(table: string) {
		const request: FakeRequest = { table, operation: "select", rows: [], filters: {} };
		const predicates: Array<(row: Row) => boolean> = [];
		const orders: Array<{ column: string; ascending: boolean }> = [];
		let limit = Infinity;

		const run = (): { data: Row[] | null; error: { message: string } | null } => {
			state.requests.push(request);
			const failure = state.failRequest(request);
			if (failure) return { data: null, error: failure };

			const matches = (row: Row) => predicates.every((predicate) => predicate(row));
			if (request.operation === "insert" || request.operation === "upsert") {
				const error = write(table, request.operation, structuredClone(request.rows));
				return error ? { data: null, error } : { data: rowsOf(table).slice(-request.rows.length), error: null };
			}
			// Row level security leaves rows out, it does not fail.
			const isHidden = DATA_TABLES.some((name) => name === table) && !canRead();
			const matched = isHidden ? [] : rowsOf(table).filter(matches);
			if (request.operation === "update") {
				for (const row of matched) Object.assign(row, request.rows[0]);
				return { data: matched, error: null };
			}
			if (table === "user_sync_quotas") {
				return {
					data: matched.map((row) => ({
						...row,
						storage_used_bytes: usedBytes(),
						storage_quota_bytes: state.quotaBytes
					})),
					error: null
				};
			}
			const sorted = [...matched].sort((a, b) => {
				for (const { column, ascending } of orders) {
					const [left, right] = [a[column] as string, b[column] as string];
					if (left !== right) return left < right === ascending ? -1 : 1;
				}
				return 0;
			});
			return { data: structuredClone(sorted.slice(0, limit)), error: null };
		};
		const compare = (column: string, value: unknown, test: (left: number, right: number) => boolean) => {
			request.filters[column] = value;
			predicates.push((row) => test(row[column] as number, value as number));
			return builder;
		};
		const mutate = (operation: Operation) => (rows: Row | Row[]) => {
			request.operation = operation;
			request.rows = Array.isArray(rows) ? rows : [rows];
			return builder;
		};
		const single = async () => {
			const { data, error } = run();
			return { data: data?.[0] ?? null, error };
		};
		const builder: Record<string, unknown> = {
			select: () => builder,
			insert: mutate("insert"),
			upsert: mutate("upsert"),
			update: mutate("update"),
			eq: (column: string, value: unknown) => compare(column, value, (left, right) => left === right),
			gt: (column: string, value: unknown) => compare(column, value, (left, right) => left > right),
			gte: (column: string, value: unknown) => compare(column, value, (left, right) => left >= right),
			lt: (column: string, value: unknown) => compare(column, value, (left, right) => left < right),
			order: (column: string, options: { ascending: boolean }) => {
				orders.push({ column, ascending: options.ascending });
				return builder;
			},
			in: (column: string, values: unknown[]) => {
				predicates.push((row) => values.includes(row[column]));
				return builder;
			},
			// Only what paging through messages asks for.
			or: (filter: string) => {
				const [, position, id] = /^position\.lt\.(\S+?),and\(position\.eq\.\1,id\.lt\.(\S+)\)$/.exec(filter)!;
				predicates.push(
					(row) =>
						(row.position as number) < Number(position) ||
						(row.position === Number(position) && (row.id as string) < id)
				);
				return builder;
			},
			abortSignal: () => builder,
			limit: (count: number) => {
				limit = count;
				return builder;
			},
			single,
			maybeSingle: single,
			then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
				Promise.resolve().then(run).then(resolve, reject)
		};
		return builder;
	}

	/** Answers a call to a function that changes the library, which refuses when `library` is not the one in use. */
	function changeLibrary(request: FakeRequest, library: string | undefined, run: () => RpcResult): RpcResult {
		state.requests.push(request);
		const failure = state.failRequest(request);
		if (failure) return { data: null, error: failure };
		if (state.plan !== "active") {
			return { data: null, error: { message: "Cloud sync is not available on this plan" } };
		}
		const isInUse = rowsOf("user_sync_preferences").some((row) => row.sync_enabled && row.created_at === library);
		if (library && !isInUse) {
			return { data: null, error: { code: "ZS410", message: "This library is no longer in Cloud Storage" } };
		}
		return run();
	}

	function savePersona(args: any): RpcResult {
		const row = { user_id: FAKE_USER_ID, id: args.p_id, encrypted_data: args.p_encrypted_data, iv: args.p_iv };
		const request: FakeRequest = { table: "user_synced_personas", operation: "upsert", rows: [row], filters: {} };
		return changeLibrary(request, args.p_library, () => {
			const stored = rowsOf("user_synced_personas").find(({ id }) => id === args.p_id);
			if (args.p_check_version && (stored?.iv ?? null) !== (args.p_base_iv ?? null)) {
				return { data: false, error: null };
			}
			const error = write("user_synced_personas", "upsert", [{ ...row, deleted: false }]);
			return { data: error ? null : true, error };
		});
	}

	function deletePersona(args: any): RpcResult {
		const request: FakeRequest = {
			table: "user_synced_personas",
			operation: "update",
			rows: [{ deleted: true }],
			filters: { id: args.p_id }
		};
		return changeLibrary(request, args.p_library, () => {
			const stored = rowsOf("user_synced_personas").find(({ id }) => id === args.p_id);
			if (stored) stored.deleted = true;
			return { data: null, error: null };
		});
	}

	function saveSettings(args: any): RpcResult {
		const row = { user_id: FAKE_USER_ID, encrypted_data: args.p_encrypted_data, iv: args.p_iv };
		const request: FakeRequest = { table: "user_synced_settings", operation: "upsert", rows: [row], filters: {} };
		return changeLibrary(request, args.p_library, () => ({
			data: null,
			error: write("user_synced_settings", "upsert", [row])
		}));
	}

	function saveChat(args: {
		p_chat_id: string;
		p_encrypted_data?: string;
		p_iv?: string;
		p_base_iv?: string;
		p_create: boolean;
		p_upserts: Array<Row & { id: string; base_iv: string | null }>;
		p_deletes: Array<{ id: string; base_iv: string | null }>;
		p_library?: string;
	}): RpcResult {
		const { p_chat_id: chatId, p_upserts: upserts, p_deletes: deletes } = args;
		const request: FakeRequest = {
			table: "save_synced_chat",
			operation: "rpc",
			rows: structuredClone(upserts),
			filters: { chat_id: chatId }
		};
		return changeLibrary(request, args.p_library, () => storeChat(chatId, args, upserts, deletes));
	}

	function storeChat(
		chatId: string,
		args: Omit<Parameters<typeof saveChat>[0], "p_chat_id" | "p_upserts" | "p_deletes">,
		upserts: Parameters<typeof saveChat>[0]["p_upserts"],
		deletes: Parameters<typeof saveChat>[0]["p_deletes"]
	): RpcResult {
		const before = structuredClone(state.tables);
		const usedBefore = usedBytes();
		const undo = () => void (state.tables = before);
		const details = args.p_encrypted_data ? { encrypted_data: args.p_encrypted_data, iv: args.p_iv } : {};
		const chat = findChat(chatId);
		const isOutdated =
			!!args.p_iv && !!chat && !chat.deleted && ![args.p_base_iv, args.p_iv].includes(chat.iv as string);
		if (!chat || chat.deleted) {
			if (!args.p_create) return { data: { status: "missing" }, error: null };
			write("user_synced_chats", "upsert", [
				{ user_id: FAKE_USER_ID, id: chatId, deleted: false, message_format: 3, ...details }
			]);
		} else {
			if (chat.message_format === 2) {
				for (const row of rowsOf("user_synced_messages")) {
					if (row.chat_id !== chatId || row.deleted) continue;
					const { message_index: index, encrypted_data, iv } = row;
					const id = legacyMessageId(chatId, index as number);
					rowsOf("user_synced_chat_messages").push({
						user_id: FAKE_USER_ID,
						chat_id: chatId,
						id,
						position: index,
						encrypted_data,
						iv
					});
				}
			}
			Object.assign(chat, details, { message_format: 3 });
		}

		const messages = rowsOf("user_synced_chat_messages");
		const find = (id: string) => messages.find((row) => row.chat_id === chatId && row.id === id);
		const conflicts = [
			...upserts.filter((row) => ![row.base_iv, row.iv].includes(find(row.id)?.iv ?? null)),
			...deletes.filter((row) => find(row.id) && find(row.id)!.iv !== row.base_iv)
		];
		if (conflicts.length > 0 || isOutdated) {
			undo();
			const ids = conflicts.map((row) => row.id);
			return { data: { status: "conflict", ids, ...(isOutdated && { details: true }) }, error: null };
		}
		for (const { id } of deletes) {
			const index = messages.findIndex((row) => row.chat_id === chatId && row.id === id);
			if (index >= 0) messages.splice(index, 1);
		}
		const changed = new Set([...upserts.filter((row) => row.base_iv), ...deletes].map((row) => row.id));
		const old = rowsOf("user_synced_messages").filter(
			(row) => row.chat_id !== chatId || !changed.has(legacyMessageId(chatId, row.message_index as number))
		);
		state.tables.set("user_synced_messages", old);
		for (const { base_iv: _base, ...row } of upserts) {
			const stored = { user_id: FAKE_USER_ID, chat_id: chatId, ...row };
			const existing = find(row.id);
			if (existing) Object.assign(existing, stored);
			else messages.push(stored);
		}
		if (usedBytes() > state.quotaBytes && usedBytes() > usedBefore) {
			undo();
			return { data: null, error: { message: `Storage quota exceeded (> ${state.quotaBytes} bytes)` } };
		}
		return { data: { status: "saved" }, error: null };
	}

	function deleteChat(chatId: string, library?: string): RpcResult {
		const request: FakeRequest = {
			table: "delete_synced_chat",
			operation: "rpc",
			rows: [],
			filters: { chat_id: chatId }
		};
		return changeLibrary(request, library, () => {
			const chat = findChat(chatId);
			if (chat) Object.assign(chat, { deleted: true, message_format: 3 });
			for (const table of ["user_synced_messages", "user_synced_chat_messages"]) {
				state.tables.set(
					table,
					rowsOf(table).filter((row) => row.chat_id !== chatId)
				);
			}
			return { data: null, error: null };
		});
	}

	const supabase = {
		from,
		rpc: async (name: string, args: any): Promise<RpcResult> => {
			if (name === "save_synced_chat") return saveChat(args);
			if (name === "delete_synced_chat") return deleteChat(args.p_chat_id, args.p_library);
			if (name === "save_synced_persona") return savePersona(args);
			if (name === "delete_synced_persona") return deletePersona(args);
			if (name === "save_synced_settings") return saveSettings(args);
			return { data: [{ allowed: usedBytes() + args.additional_bytes <= state.quotaBytes }], error: null };
		},
		functions: {
			invoke: async () => {
				state.purgeCount += 1;
				state.tables.clear();
				state.blobs.clear();
				return { data: { success: true }, error: null };
			}
		},
		storage: {
			from: () => ({
				upload: async (path: string, blob: Blob) => {
					state.blobs.set(path, blob);
					return { error: null };
				},
				download: async (path: string) => {
					const blob = state.blobs.get(path);
					if (state.failDownload) return { data: null, error: { message: "network request failed" } };
					return blob
						? { data: blob, error: null }
						: { data: null, error: { message: "Object not found", statusCode: "404" } };
				},
				remove: async (paths: string[]) => {
					for (const path of paths) state.blobs.delete(path);
					return { error: null };
				}
			})
		}
	};

	return { state, supabase, rowsOf, usedBytes };
}

export type FakeCloudBackend = ReturnType<typeof createFakeCloudBackend>;
