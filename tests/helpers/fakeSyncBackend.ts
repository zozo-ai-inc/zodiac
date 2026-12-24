/**
 * In-memory stand-in for the parts of Supabase that Cloud Sync talks to: the sync tables with their storage quota,
 * the encrypted media bucket and the purge function. Encryption and IndexedDB stay real in the tests that use it.
 */

type Row = Record<string, unknown>;
type Operation = "select" | "insert" | "upsert" | "update";

export interface FakeRequest {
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
	user_synced_messages: ["user_id", "chat_id", "message_index"]
};
const DATA_TABLES = [
	"user_synced_chats",
	"user_synced_messages",
	"user_synced_personas",
	"user_synced_settings"
] as const;

export const FAKE_USER_ID = "00000000-0000-4000-8000-000000000001";

function hexByteLength(value: unknown): number {
	return typeof value === "string" ? (value.length - 2) / 2 : 0;
}

export function createFakeSyncBackend() {
	const state = {
		tables: new Map<string, Row[]>(),
		blobs: new Map<string, Blob>(),
		quotaBytes: 5 * 1024 ** 3,
		requests: [] as FakeRequest[],
		purgeCount: 0,
		/** Return an error to make a request fail, as the database or the network would. */
		failRequest: (_request: FakeRequest): { message: string } | null => null,
		failDownload: false
	};

	const rowsOf = (table: string): Row[] => {
		if (!state.tables.has(table)) state.tables.set(table, []);
		return state.tables.get(table)!;
	};
	const usedBytes = (): number => {
		let total = 0;
		for (const table of DATA_TABLES) {
			for (const row of rowsOf(table)) {
				if (!row.deleted) total += hexByteLength(row.encrypted_data) + hexByteLength(row.iv);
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
			else rowsOf(table).push({ created_at: new Date().toISOString(), ...row });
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
		let order: { column: string; ascending: boolean } | null = null;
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
			const matched = rowsOf(table).filter(matches);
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
			const sorted = order
				? [...matched].sort((a, b) => {
						const [left, right] = [a[order!.column] as string, b[order!.column] as string];
						return (left < right ? -1 : left > right ? 1 : 0) * (order!.ascending ? 1 : -1);
					})
				: matched;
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
				order = { column, ascending: options.ascending };
				return builder;
			},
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

	const supabase = {
		from,
		rpc: async (_name: string, args: { additional_bytes: number }) => ({
			data: [{ allowed: usedBytes() + args.additional_bytes <= state.quotaBytes }],
			error: null
		}),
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

export type FakeSyncBackend = ReturnType<typeof createFakeSyncBackend>;
