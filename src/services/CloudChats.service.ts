/**
 * Chats in Cloud Storage: one encrypted row per chat with its details, and one per message.
 *
 * A chat is in `message_format` 2 while its messages are where versions up to v1.8.19 keep them, one row per position
 * in `user_synced_messages`. The first change made here moves it to format 3, one row per message id in
 * `user_synced_chat_messages`, which the database does itself by copying the encrypted rows. Until then the messages
 * are read from where they are and given the same ids the database will give them.
 *
 * Every write names the version of each message it changes. A row's `iv` is random for every encryption, so it serves as
 * that version. Another device's newer version is never overwritten without the change saying so.
 *
 * A change the user made that cannot be uploaded is kept by PendingSaves.service.ts exactly as it would have been sent.
 * Everything read here has those changes on top, and versions build on theirs, so later changes can follow them.
 */
import { dispatchAppEvent } from "../events";
import { isBlobReference, type BlobReference } from "../types/BlobReference";
import { ChatChangeError, type ChatChange, type DbChat } from "../types/Chat";
import type { ChatMessage, MessagePart } from "../types/ChatMessage";
import type { Json } from "../types/database.types";
import type { ChatSaveRequest, EncryptedRow, MessageUpsert, PendingChatSave } from "../types/PendingSave";
import type { LoadedPage, OlderMessages } from "../types/LibraryStorage";
import { runExclusively } from "../utils/exclusive";
import { convertLegacyChatContent } from "../utils/legacyMessage";
import { hasSameContent } from "../utils/messageContent";
import { byPosition, legacyMessageId } from "../utils/messageIds";
import { messageFromJson, messageToJson } from "../utils/messageJson";
import * as blobStore from "./BlobStore.service";
import * as crypto from "./Crypto.service";
import * as pendingSaves from "./PendingSaves.service";
import { getCurrentUser, supabase } from "./Supabase.service";
import {
	assertLibraryInUse,
	canUpload,
	getOpenLibrary,
	isCloudQuotaExceededError,
	notifyChangeKept,
	notifyChangeRefused,
	notifyIfCloudQuotaExceeded
} from "./CloudAccount.service";

/** Independent of the server's own limit on rows per request, which is higher. */
const READ_PAGE_SIZE = 500;
const SAVE_MAX_ROWS = 1000;
const SAVE_MAX_BYTES = 6_500_000;
/** How often a change is applied again to a message that other devices keep changing. */
const MAX_REAPPLIES = 5;

export interface ChatRow {
	id: string;
	encrypted_data: string;
	iv: string;
	deleted: boolean;
	message_format: number;
}

interface ChatState {
	format: number;
	/** The number of messages released versions expect, which they read from the old rows. */
	messageCount: number;
	/** Messages kept in the chat's own row, as the first version of Cloud Storage did, until the chat is next saved. */
	inlineContent?: unknown[];
	/** The chat's details as this device last saw them, and the version that was. */
	details?: DbChat;
	iv?: string;
}

interface Upsert {
	message: ChatMessage;
	/** The version this replaces. Absent for a new message. */
	previous?: ChatMessage;
}

type SaveResult =
	| { status: "saved"; stored: ChatMessage[] }
	| { status: "missing" }
	/** `details` says that the chat's own details changed elsewhere, `ids` which messages did. */
	| { status: "conflict"; ids: string[]; details?: boolean };

const states = new Map<string, ChatState>();
/** The stored version of each message read or saved here. Messages are never modified, so it stays true. */
const versions = new WeakMap<ChatMessage, string>();

export function clearCache(): void {
	states.clear();
}

async function getAccess(): Promise<{ userId: string; key: CryptoKey; library: string | undefined }> {
	const library = getOpenLibrary();
	const user = canUpload() ? await getCurrentUser() : null;
	const key = crypto.getCachedKey();
	if (!user || !key) throw new Error("Cloud Storage is locked. Unlock it and try again.");
	return { userId: user.id, key, library };
}

const encryptJson = async (key: CryptoKey, value: unknown): Promise<EncryptedRow> => {
	const { ciphertext, iv } = await crypto.encrypt(key, JSON.stringify(value));
	return { encrypted_data: crypto.toHex(ciphertext), iv: crypto.toHex(iv) };
};

const decryptJson = async (key: CryptoKey, row: EncryptedRow): Promise<any> =>
	JSON.parse(await crypto.decrypt(key, crypto.fromHex(row.encrypted_data), crypto.fromHex(row.iv)));

const isAborted = (signal?: AbortSignal) => {
	if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
};

// ── Chat details ────────────────────────────────────────────────────────────

/** Every chat row, deleted ones included. Throws when they cannot all be read. */
export async function fetchChatRows(): Promise<ChatRow[]> {
	const { userId } = await getAccess();
	const rows: ChatRow[] = [];
	while (true) {
		let query = supabase
			.from("user_synced_chats")
			.select("id, encrypted_data, iv, deleted, message_format")
			.eq("user_id", userId)
			.order("id", { ascending: true })
			.limit(READ_PAGE_SIZE);
		if (rows.length > 0) query = query.gt("id", rows[rows.length - 1].id);
		const { data, error } = await query;
		if (error) throw new Error(`Failed to read your cloud chats: ${error.message}`);
		if (data.length === 0) break;
		rows.push(...data);
	}
	const pending = await pendingSaves.list("chat");
	const existing = new Map(rows.map((row) => [row.id, row]));
	return [...new Set([...existing.keys(), ...pending.map((save) => save.entityId)])].flatMap((id) => {
		const changes = pending.filter((save) => save.entityId === id);
		return withPendingDetails(existing.get(id) ?? null, changes) ?? [];
	});
}

/** A chat's row with the changes on top that wait to be uploaded. */
function withPendingDetails(row: ChatRow | null, pending: PendingChatSave[]): ChatRow | null {
	const create = pending.find((save) => save.request.p_create);
	const existing = row && !row.deleted ? row : null;
	if (!existing && !create) return row;
	const latest = pending.findLast((save) => save.request.p_iv)?.request;
	return {
		id: existing?.id ?? create!.entityId,
		deleted: false,
		message_format: existing?.message_format ?? 3,
		encrypted_data: latest?.p_encrypted_data ?? existing!.encrypted_data,
		iv: latest?.p_iv ?? existing!.iv
	};
}

const toDetails = (id: string, json: any): DbChat => ({
	id,
	title: typeof json?.title === "string" ? json.title : "",
	timestamp: typeof json?.timestamp === "number" ? json.timestamp : Date.now(),
	lastModified: json?.lastModified ? new Date(json.lastModified) : undefined,
	groupChat: json?.groupChat,
	content: []
});

/** Decrypts a chat's details. Its messages are loaded separately. */
export async function readChatRow(row: ChatRow): Promise<DbChat> {
	const key = crypto.getCachedKey();
	if (!key) throw new Error("Cloud Storage is locked. Unlock it and try again.");
	const json = await decryptJson(key, row);
	const inlineContent = Array.isArray(json?.content) ? json.content : undefined;
	const details = toDetails(row.id, json);
	states.set(row.id, {
		format: row.message_format,
		messageCount: typeof json?.messageCount === "number" ? json.messageCount : (inlineContent?.length ?? 0),
		inlineContent,
		details,
		iv: row.iv
	});
	return details;
}

/** Every chat's details. Throws when they could not be read, which is different from having none. */
export async function listChats(): Promise<DbChat[]> {
	const rows = (await fetchChatRows()).filter((row) => !row.deleted);
	const results = await Promise.allSettled(rows.map(readChatRow));
	return results.flatMap((result) => {
		if (result.status === "fulfilled") return result.value;
		console.error("Failed to decrypt a chat", result.reason);
		return [];
	});
}

/** A chat's details as they are now, or null when the chat does not exist. */
export async function getChat(chatId: string): Promise<DbChat | null> {
	const row = withPendingDetails(await fetchChatRow(chatId), await pendingSaves.list("chat", chatId));
	return row ? await readChatRow(row) : null;
}

async function fetchChatRow(chatId: string): Promise<ChatRow | null> {
	const { userId } = await getAccess();
	const { data, error } = await supabase
		.from("user_synced_chats")
		.select("id, encrypted_data, iv, deleted, message_format")
		.eq("user_id", userId)
		.eq("id", chatId)
		.eq("deleted", false)
		.maybeSingle();
	if (error) throw new Error(`Failed to read the chat: ${error.message}`);
	return data;
}

/** Released versions parse this too, so its fields keep their names. */
function chatDetailsToJson(chat: DbChat, messageCount: number) {
	return {
		syncVersion: 2,
		id: chat.id,
		title: chat.title,
		timestamp: chat.timestamp,
		lastModified: chat.lastModified ?? null,
		groupChat: chat.groupChat,
		messageCount
	};
}

const isSame = (a: DbChat, b: DbChat, field: "title" | "groupChat") =>
	JSON.stringify(a[field]) === JSON.stringify(b[field]);

/**
 * Combines details changed here with ones changed elsewhere since `base`. What only one side changed is kept. When both
 * changed the same thing, `preferred` decides: what the user does right now is newer than what the cloud has, but a
 * change that waited to be uploaded is not.
 */
function mergeDetails(base: DbChat, ours: DbChat, theirs: DbChat, preferred: "ours" | "theirs"): DbChat {
	const pick = <K extends "title" | "groupChat">(field: K): DbChat[K] => {
		if (isSame(ours, base, field)) return theirs[field];
		return preferred === "ours" || isSame(theirs, base, field) ? ours[field] : theirs[field];
	};
	const lastModified = Math.max(ours.lastModified?.getTime() ?? 0, theirs.lastModified?.getTime() ?? 0);
	return {
		...theirs,
		title: pick("title"),
		groupChat: pick("groupChat"),
		lastModified: lastModified > 0 ? new Date(lastModified) : undefined
	};
}

// ── Reading messages ────────────────────────────────────────────────────────

/** A chat never goes back to format 2, but another device can move it to 3 at any time. */
async function getState(chatId: string): Promise<ChatState> {
	const known = states.get(chatId);
	if (known?.format === 3) return known;
	try {
		if (!(await getChat(chatId))) throw new ChatChangeError("chat-deleted");
	} catch (error) {
		// Out of reach. Changes can still be kept, based on what is known.
		if (!known || error instanceof ChatChangeError) throw error;
	}
	return states.get(chatId)!;
}

type MessageRow = OlderMessages & EncryptedRow;

/** Message rows with the changes on top that wait to be uploaded. New messages are added where they are in range. */
function withPendingMessages(
	rows: MessageRow[],
	pending: PendingChatSave[],
	range: { before?: OlderMessages; after?: OlderMessages | null } = {}
): MessageRow[] {
	const result = new Map(rows.map((row) => [row.id, row]));
	const added = new Set<string>();
	for (const { request } of pending) {
		for (const { id } of request.p_deletes) result.delete(id);
		for (const { base_iv, ...row } of request.p_upserts) {
			const isInRange =
				(!range.before || byPosition(row, range.before) < 0) &&
				(!range.after || byPosition(row, range.after) > 0);
			if (base_iv === null && isInRange) added.add(row.id);
			if (result.has(row.id) || added.has(row.id)) result.set(row.id, row);
		}
	}
	return [...result.values()];
}

async function readMessageRow(key: CryptoKey, row: MessageRow): Promise<ChatMessage> {
	const message = messageFromJson(await decryptJson(key, row), row.id, row.position);
	versions.set(message, row.iv);
	return message;
}

/**
 * Loads the messages before a point in a chat, or its latest ones, in order. A message that cannot be decrypted is left
 * out, or fails the call when `requireAll` is set. With `isRowRead`, the caller has just used readChatRow(), so the row
 * is not fetched again to find out where the messages are.
 */
export async function loadMessages(
	chatId: string,
	options: {
		before?: OlderMessages;
		limit?: number;
		signal?: AbortSignal;
		requireAll?: boolean;
		isRowRead?: boolean;
	} = {}
): Promise<LoadedPage> {
	const { limit = Infinity, signal, requireAll } = options;
	const { userId, key } = await getAccess();
	const { format, inlineContent } = (options.isRowRead && states.get(chatId)) || (await getState(chatId));

	const fetchPage = async (before: OlderMessages | undefined, size: number) => {
		if (format === 2) {
			let query = supabase
				.from("user_synced_messages")
				.select("message_index, encrypted_data, iv")
				.eq("user_id", userId)
				.eq("chat_id", chatId)
				.eq("deleted", false)
				.order("message_index", { ascending: false })
				.limit(size);
			if (before) query = query.lt("message_index", before.position);
			if (signal) query = query.abortSignal(signal);
			const { data, error } = await query;
			const rows = data?.map(({ message_index, ...row }) => ({
				...row,
				id: legacyMessageId(chatId, message_index),
				position: message_index
			}));
			return { rows, error };
		}
		let query = supabase
			.from("user_synced_chat_messages")
			.select("id, position, encrypted_data, iv")
			.eq("user_id", userId)
			.eq("chat_id", chatId)
			.order("position", { ascending: false })
			.order("id", { ascending: false })
			.limit(size);
		if (before) {
			const { id, position } = before;
			query = query.or(`position.lt.${position},and(position.eq.${position},id.lt.${id})`);
		}
		if (signal) query = query.abortSignal(signal);
		const { data, error } = await query;
		return { rows: data, error };
	};

	// Newest first. One more than asked for tells whether there are older ones.
	const rows: MessageRow[] = [];
	while (rows.length <= limit) {
		const size = Math.min(READ_PAGE_SIZE, limit + 1 - rows.length);
		const { rows: page, error } = await fetchPage(rows.at(-1) ?? options.before, size);
		isAborted(signal);
		if (error || !page) throw new Error(`Failed to read messages: ${error?.message}`);
		rows.push(...page);
		if (page.length < size) break;
	}
	const older = rows.length > limit ? rows[limit - 1] : null;
	const shown = withPendingMessages(rows.slice(0, limit), await pendingSaves.list("chat", chatId), {
		before: options.before,
		after: older
	});

	const results = await Promise.allSettled(shown.map((row) => readMessageRow(key, row)));
	isAborted(signal);
	const messages = results.flatMap((result) => {
		if (result.status === "fulfilled") return result.value;
		console.error(`Failed to decrypt a message of chat ${chatId}`, result.reason);
		if (requireAll) throw new Error("Not all messages of this chat could be read.");
		return [];
	});
	messages.sort(byPosition);

	if (inlineContent && !older && !options.before) {
		const stored = new Set(shown.map((row) => row.id));
		const inline = convertLegacyChatContent(chatId, inlineContent).filter((message) => !stored.has(message.id));
		return { messages: [...inline, ...messages].sort(byPosition), older: null };
	}
	return { messages, older: older && { id: older.id, position: older.position } };
}

/** Reads messages by id as they are now. Ones that no longer exist are left out. */
async function loadMessagesById(chatId: string, ids: string[]): Promise<ChatMessage[]> {
	if (ids.length === 0) return [];
	const { userId, key } = await getAccess();
	// Many ids would make a longer address than the server takes.
	if ((await getState(chatId)).format === 2 || ids.length > 100) {
		const { messages } = await loadMessages(chatId);
		return messages.filter((message) => ids.includes(message.id));
	}
	const { data, error } = await supabase
		.from("user_synced_chat_messages")
		.select("id, position, encrypted_data, iv")
		.eq("user_id", userId)
		.eq("chat_id", chatId)
		.in("id", ids);
	if (error) throw new Error(`Failed to read messages: ${error.message}`);
	const rows = withPendingMessages(data, await pendingSaves.list("chat", chatId));
	return await Promise.all(rows.filter((row) => ids.includes(row.id)).map((row) => readMessageRow(key, row)));
}

// ── Media ───────────────────────────────────────────────────────────────────

function blobIdsOf(messages: Iterable<ChatMessage>): Set<string> {
	const ids = new Set<string>();
	for (const message of messages) {
		for (const part of message.content) {
			if ("data" in part && isBlobReference(part.data)) ids.add(part.data.blobId);
			if ("signature" in part && isBlobReference(part.signature)) ids.add(part.signature.blobId);
		}
	}
	return ids;
}

function deleteBlobs(blobIds: Iterable<string>): void {
	const ids = [...blobIds];
	if (ids.length === 0) return;
	blobStore.deleteBlobsBatch(ids).catch((error) => console.warn(`Failed to delete ${ids.length} blobs`, error));
}

/**
 * Null means the blob is gone for good, so the media stays unresolved for the takeout serializer to leave out
 * and report. Any other failure throws: skipping media over a network blip would produce a file that looks
 * complete, which users then trust before deleting the original.
 */
async function downloadUnlessGone(reference: BlobReference): Promise<Uint8Array | null> {
	try {
		return (await blobStore.downloadDecryptedBlob(reference)).data;
	} catch (error) {
		if (error instanceof blobStore.BlobNotFoundError) return null;
		throw error;
	}
}

async function withMedia(part: MessagePart): Promise<MessagePart> {
	let next = part;
	if ((next.type === "text" || next.type === "image") && isBlobReference(next.signature)) {
		const bytes = await downloadUnlessGone(next.signature);
		next = { ...next, signature: bytes ? new TextDecoder().decode(bytes) : undefined };
	}
	if ((next.type !== "image" && next.type !== "file") || !isBlobReference(next.data)) return next;
	const bytes = await downloadUnlessGone(next.data);
	if (!bytes) return next;
	return next.type === "image"
		? { ...next, data: blobStore.uint8ArrayToBase64(bytes) }
		: { ...next, data: blobStore.uint8ArrayToBlob(bytes, next.mimeType) };
}

/** Puts media kept in encrypted storage back into messages, for a copy that has to work without the cloud. */
export async function loadMedia(messages: ChatMessage[]): Promise<ChatMessage[]> {
	return await Promise.all(
		messages.map(async (message) => ({ ...message, content: await Promise.all(message.content.map(withMedia)) }))
	);
}

/** All of a chat's messages with their media, or an error when any of it could still be read later. */
export async function loadCompleteMessages(
	chatId: string,
	options: { media?: boolean; signal?: AbortSignal; isRowRead?: boolean } = {}
): Promise<ChatMessage[]> {
	const { signal, isRowRead } = options;
	const { messages } = await loadMessages(chatId, { signal, isRowRead, requireAll: true });
	return options.media ? await loadMedia(messages) : messages;
}

// ── Writing ─────────────────────────────────────────────────────────────────

type SendResult = { status: "saved" } | Exclude<SaveResult, { status: "saved" }>;

/** Throws a LibraryMovedError when `library` is not in use any more. Every other failure is in the result. */
async function sendRequest(request: ChatSaveRequest, library: string | undefined) {
	const { p_upserts, p_deletes, ...details } = request;
	const { data, error } = await supabase.rpc("save_synced_chat", {
		...details,
		p_library: library,
		p_upserts: p_upserts as unknown as Json,
		p_deletes: p_deletes as unknown as Json
	});
	assertLibraryInUse(error);
	return error ? { error, result: null } : { error: null, result: data as SendResult };
}

/**
 * Sends a change in as many requests as its size needs. Each is saved whole or not at all. Details go with the last one,
 * unless the chat has yet to be created.
 *
 * With `keepIfFailed`, requests that cannot be delivered are kept to be retried and count as saved. They are kept from
 * the start when earlier changes to the chat still wait, since those have to go first.
 */
async function save(args: {
	chatId: string;
	details?: DbChat;
	create?: boolean;
	upserts: Upsert[];
	deletes?: ChatMessage[];
	keepIfFailed?: boolean;
	quietIds?: string[];
}): Promise<SaveResult> {
	const { chatId, details, create, upserts, keepIfFailed, quietIds = [] } = args;
	const { key, library } = await getAccess();

	const stored: ChatMessage[] = [];
	let isKeeping = (await pendingSaves.list("chat", chatId)).length > 0;
	if (isKeeping && !keepIfFailed) throw new Error("This chat has changes that have not been uploaded yet.");
	let isFirst = true;
	let deletes = (args.deletes ?? []).map((message) => ({ id: message.id, base_iv: versions.get(message) ?? null }));
	let batch: Array<{ row: MessageUpsert; message: ChatMessage }> = [];
	let batchBytes = 0;
	let uploadedBlobIds: string[] = [];

	const store = async (bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<BlobReference | null> => {
		if (bytes.byteLength <= blobStore.BLOB_SIZE_THRESHOLD) return null;
		try {
			const reference = await blobStore.uploadEncryptedBlob(bytes, mimeType);
			uploadedBlobIds.push(reference.blobId);
			return reference;
		} catch (error) {
			console.warn("Failed to upload media, so it is saved inside its message", error);
			return null;
		}
	};

	const send = async (isLast: boolean): Promise<Exclude<SaveResult, { status: "saved" }> | null> => {
		const state = states.get(chatId);
		const written = details && (create ? isFirst : isLast) ? details : undefined;
		const row = written && (await encryptJson(key, chatDetailsToJson(written, state?.messageCount ?? 0)));
		const request: ChatSaveRequest = {
			p_chat_id: chatId,
			...(row && { p_encrypted_data: row.encrypted_data, p_iv: row.iv, p_base_iv: state?.iv }),
			p_create: !!create && isFirst,
			p_upserts: batch.map((entry) => entry.row),
			p_deletes: deletes
		};
		// Media of what is replaced or deleted, unless something still uses it.
		const kept = blobIdsOf([...stored, ...batch.map((entry) => entry.message)]);
		const replaced = blobIdsOf([...upserts.flatMap(({ previous }) => previous ?? []), ...(args.deletes ?? [])]);
		const replacedBlobIds = isLast ? [...replaced].filter((blobId) => !kept.has(blobId)) : [];

		if (!isKeeping) {
			const { result, error } = await sendRequest(request, library);
			if (error) {
				// Only the database's own errors have a code. After any other, the change may have been saved all the
				// same, and its messages would point to media that is gone.
				if (!error.code) uploadedBlobIds = [];
				const isQuotaExceeded = isCloudQuotaExceededError(error);
				isKeeping = !!keepIfFailed && (isQuotaExceeded || pendingSaves.isWorthRetrying(error));
				if (!isKeeping) {
					await notifyIfCloudQuotaExceeded(error);
					throw new Error(`Couldn't save this chat to Cloud Storage: ${error.message}`, { cause: error });
				}
				void notifyChangeKept(error);
			} else if (result.status !== "saved") {
				return result;
			} else {
				deleteBlobs(replacedBlobIds);
			}
		}
		if (isKeeping) {
			const base = written && state?.details;
			await pendingSaves.add("chat", {
				entityId: chatId,
				request,
				baseDetails: base && (await encryptJson(key, chatDetailsToJson(base, 0))),
				quietIds,
				replacedBlobIds
			});
		}

		states.set(chatId, {
			messageCount: 0,
			...state,
			format: 3,
			...(row && { inlineContent: undefined, details: written, iv: row.iv })
		});
		for (const entry of batch) {
			versions.set(entry.message, entry.row.iv);
			stored.push(entry.message);
		}
		isFirst = false;
		deletes = [];
		batch = [];
		batchBytes = 0;
		uploadedBlobIds = [];
		return null;
	};

	try {
		for (const { message, previous } of upserts) {
			const json = await messageToJson(message, store);
			const encrypted = await encryptJson(key, json);
			const bytes = encrypted.encrypted_data.length;
			if (batch.length > 0 && (batchBytes + bytes > SAVE_MAX_BYTES || batch.length >= SAVE_MAX_ROWS)) {
				const refusal = await send(false);
				if (refusal) {
					deleteBlobs(uploadedBlobIds);
					return refusal;
				}
			}
			const { id, position } = message;
			batch.push({
				row: { id, position, ...encrypted, base_iv: (previous && versions.get(previous)) ?? null },
				// What was uploaded stays a reference, so saving the message again does not upload it again.
				message: messageFromJson(json, id, position)
			});
			batchBytes += bytes;
		}
		const refusal = await send(true);
		if (refusal) {
			deleteBlobs(uploadedBlobIds);
			return refusal;
		}
		return { status: "saved", stored };
	} catch (error) {
		deleteBlobs(uploadedBlobIds);
		throw error;
	}
}

/** Gives messages kept in the chat's own row rows of their own. The chat's next save then drops them from there. */
async function storeInlineContent(chatId: string): Promise<ChatMessage[]> {
	for (let attempt = 0; (await getState(chatId)).inlineContent && attempt < MAX_REAPPLIES; attempt++) {
		const { messages } = await loadMessages(chatId);
		const upserts = messages.filter((message) => !versions.has(message)).map((message) => ({ message }));
		if (upserts.length === 0) return messages;
		const result = await save({ chatId, upserts });
		if (result.status === "missing") throw new ChatChangeError("chat-deleted");
		// A conflict means another device is doing the same, so look again at what is left.
		if (result.status === "saved")
			return [...messages.filter((message) => versions.has(message)), ...result.stored];
	}
	return [];
}

/**
 * Saves a change to a chat. `loaded` are its messages as this device last saw them; ones it does not have are read
 * first. `options.details` are written as they are, or not at all when null; without them the chat's own are updated.
 * With `options.keepIfFailed`, a change that cannot be uploaded now is kept to be retried and counts as saved. Returns
 * the messages that were added and edited, as they are stored, and the chat's details.
 */
export async function changeChat(
	chatId: string,
	change: ChatChange,
	loaded: ChatMessage[],
	options: { details?: DbChat | null; keepIfFailed?: boolean } = {}
): Promise<{ messages: ChatMessage[]; details: DbChat }> {
	return await runExclusively(lockName(chatId), async () => {
		await retryPendingSaves(chatId);
		return await changeChatLocked(chatId, change, loaded, options);
	});
}

const lockName = (chatId: string) => `zodiac-synced-chat-${chatId}`;

async function changeChatLocked(
	chatId: string,
	change: ChatChange,
	loaded: ChatMessage[],
	options: { details?: DbChat | null; keepIfFailed?: boolean }
): Promise<{ messages: ChatMessage[]; details: DbChat }> {
	const current = new Map(loaded.map((message) => [message.id, message]));
	const edits = change.edit ?? [];

	for (const message of await storeInlineContent(chatId)) current.set(message.id, message);

	const needed = [...edits.map((edit) => edit.id), ...(change.remove ?? [])];
	for (const message of await loadMessagesById(
		chatId,
		needed.filter((id) => !current.has(id))
	)) {
		current.set(message.id, message);
	}

	let base = (await getState(chatId)).details!;
	let details = options.details ?? { ...base, ...change.details, lastModified: new Date() };

	for (let attempt = 0; ; attempt++) {
		const upserts: Upsert[] = (change.add ?? []).map((message) => ({ message }));
		for (const edit of edits) {
			const previous = current.get(edit.id);
			if (previous) upserts.push({ message: { ...edit.change(previous), id: edit.id }, previous });
			else if (!edit.onNewerVersion) throw new ChatChangeError("message-changed");
		}
		const deletes = (change.remove ?? []).flatMap((id) => current.get(id) ?? []);

		const result = await save({
			chatId,
			details: options.details === null ? undefined : details,
			upserts,
			deletes,
			keepIfFailed: options.keepIfFailed,
			quietIds: edits.filter((edit) => edit.onNewerVersion).map((edit) => edit.id)
		});
		if (result.status === "missing") throw new ChatChangeError("chat-deleted");
		if (result.status === "saved") {
			return { messages: result.stored, details: options.details === null ? base : details };
		}

		const canReapply = result.ids.every((id) => edits.some((edit) => edit.id === id && edit.onNewerVersion));
		if (!canReapply || attempt >= MAX_REAPPLIES) throw new ChatChangeError("message-changed");
		if (result.details) {
			const theirs = await getChat(chatId);
			if (!theirs) throw new ChatChangeError("chat-deleted");
			details = mergeDetails(base, details, theirs, "ours");
			base = theirs;
		}
		for (const id of result.ids) current.delete(id);
		for (const message of await loadMessagesById(chatId, result.ids)) current.set(message.id, message);
	}
}

/** Stores a chat that is not in the cloud yet. Nothing of it stays there when that fails. */
export async function createChat(chat: DbChat, options: { keepIfFailed?: boolean } = {}): Promise<ChatMessage[]> {
	states.delete(chat.id);
	try {
		const result = await save({
			chatId: chat.id,
			details: { ...chat, content: [] },
			create: true,
			upserts: chat.content.map((message) => ({ message })),
			keepIfFailed: options.keepIfFailed
		});
		if (result.status !== "saved") throw new Error("This chat is already in Cloud Storage.");
		return result.stored;
	} catch (error) {
		if (states.has(chat.id)) await deleteChat(chat.id).catch((undo) => console.warn("Failed to undo a chat", undo));
		throw error;
	}
}

/**
 * Brings the cloud up to date with a whole chat from elsewhere, creating it if needed. With `replace` the cloud ends up
 * with exactly that chat. Otherwise nothing is removed, and where both have a message, the chat changed last wins.
 */
export async function uploadChat(chat: DbChat, options: { replace?: boolean } = {}): Promise<void> {
	const existing = await getChat(chat.id);
	if (!existing) {
		await createChat(chat);
		return;
	}
	const { messages } = await loadMessages(chat.id, { requireAll: true });
	await bringUpToDate(existing, messages, chat, options);
}

const isNewer = (a: DbChat, b: DbChat) => (a.lastModified?.getTime() ?? 0) > (b.lastModified?.getTime() ?? 0);

/**
 * Does the same as uploadChat() for a chat on this device, given the cloud's `row` of it. The device's chat is read whole
 * only when some of it has to be uploaded, because reading its media is slow.
 */
export async function uploadStoredChat(
	row: ChatRow,
	chat: { details: DbChat; messageIds: string[]; read: () => Promise<DbChat> }
): Promise<void> {
	const existing = await readChatRow(row);
	const { messages } = await loadMessages(row.id, { requireAll: true, isRowRead: true });
	const storedIds = new Set(messages.map((message) => message.id));
	if (!isNewer(chat.details, existing) && chat.messageIds.every((id) => storedIds.has(id))) return;
	await bringUpToDate(existing, messages, await chat.read());
}

/** `existing` and `messages` are the chat as the cloud has it. */
async function bringUpToDate(
	existing: DbChat,
	messages: ChatMessage[],
	chat: DbChat,
	options: { replace?: boolean } = {}
): Promise<void> {
	const stored = new Map(messages.map((message) => [message.id, message]));
	const wins = options.replace || isNewer(chat, existing);
	const change: ChatChange = {
		add: chat.content.filter((message) => !stored.has(message.id)),
		edit: wins
			? chat.content.flatMap((message) => {
					const current = stored.get(message.id);
					if (!current || (hasSameContent(current, message) && current.position === message.position))
						return [];
					return { id: message.id, change: () => message };
				})
			: [],
		remove: options.replace
			? messages.filter(({ id }) => !chat.content.some((message) => message.id === id)).map(({ id }) => id)
			: []
	};
	const hasChanges = [change.add, change.edit, change.remove].some((list) => list!.length > 0);
	if (wins || hasChanges) {
		await changeChat(chat.id, change, messages, { details: wins ? { ...chat, content: [] } : existing });
	}
}

export async function deleteChat(chatId: string): Promise<void> {
	await runExclusively(lockName(chatId), () => deleteChatLocked(chatId));
}

async function deleteChatLocked(chatId: string): Promise<void> {
	// The database would delete it without the key as well, but its media could not be found then.
	const { library } = await getAccess();
	// The references to its media are inside its messages, so they have to be read while those exist.
	const blobIds = await loadMessages(chatId).then(
		({ messages }) => blobIdsOf(messages),
		(error) => {
			console.warn("Could not look up a deleted chat's media, which is kept", error);
			return new Set<string>();
		}
	);
	const { error } = await supabase.rpc("delete_synced_chat", { p_chat_id: chatId, p_library: library });
	assertLibraryInUse(error);
	if (error) throw new Error(`Failed to delete the chat: ${error.message}`);
	states.delete(chatId);
	await pendingSaves.removeAllOf(chatId);
	deleteBlobs(blobIds);
}

// ── Retrying ────────────────────────────────────────────────────────────────

/** Uploads what waits for a chat. */
export async function retryChat(chatId: string): Promise<void> {
	await runExclusively(lockName(chatId), () => retryPendingSaves(chatId));
}

/**
 * Uploads what waits for a chat, oldest first, until something cannot be delivered. Whatever another device changed in
 * the meantime is newer and stays. Must run under the chat's lock.
 */
async function retryPendingSaves(chatId: string): Promise<void> {
	const waiting = await pendingSaves.list("chat", chatId);
	if (waiting.length === 0) return;
	const { library } = await getAccess();
	let isChanged = false;
	let refused: "chat-deleted" | "message-changed" | undefined;

	retrying: for (let pending of waiting) {
		for (let attempt = 0; attempt < MAX_REAPPLIES; attempt++) {
			const { result, error } = await sendRequest(pending.request, library);
			if (error) break retrying;
			if (result.status === "saved") {
				await pendingSaves.remove(pending);
				deleteBlobs(pending.replacedBlobIds);
				break;
			}

			isChanged = true;
			const rebased = result.status === "conflict" ? await rebase(pending, result) : null;
			if (!rebased) {
				// The chat is gone, and with it everything the changes after this one build on.
				await pendingSaves.removeAllOf(chatId);
				states.delete(chatId);
				refused = "chat-deleted";
				break retrying;
			}
			if (rebased.isRefused) refused = "message-changed";
			pending = rebased.save;
			await pendingSaves.update(pending);
		}
	}

	if (!isChanged) return;
	if (refused !== "chat-deleted") await getChat(chatId);
	if (refused) notifyChangeRefused(refused);
	dispatchAppEvent("cloud-chat-changed", { chatId });
}

/**
 * Reads a change that waits to be uploaded, with its media, to make it somewhere else. `details` is the whole chat's when
 * the change creates it, and otherwise what it changed about them.
 */
export async function readPendingSave(
	pending: PendingChatSave
): Promise<{ change: ChatChange; newChat: DbChat | null }> {
	const { key } = await getAccess();
	const { p_upserts, p_deletes, p_create, p_encrypted_data, p_iv } = pending.request;
	const readDetails = async (row: EncryptedRow) => toDetails(pending.entityId, await decryptJson(key, row));

	const messages = await loadMedia(await Promise.all(p_upserts.map((row) => readMessageRow(key, row))));
	const ours = p_encrypted_data && p_iv ? await readDetails({ encrypted_data: p_encrypted_data, iv: p_iv }) : null;
	if (p_create && ours) return { change: {}, newChat: { ...ours, content: messages } };

	const base = pending.baseDetails ? await readDetails(pending.baseDetails) : null;
	const isNew = (_message: ChatMessage, index: number) => p_upserts[index].base_iv === null;
	return {
		newChat: null,
		change: {
			add: messages.filter(isNew),
			edit: messages
				.filter((message, index) => !isNew(message, index))
				.map((message) => ({ id: message.id, change: () => message, onNewerVersion: true })),
			remove: p_deletes.map(({ id }) => id),
			details: {
				...(ours && !(base && isSame(ours, base, "title")) && { title: ours.title }),
				...(ours && !(base && isSame(ours, base, "groupChat")) && { groupChat: ours.groupChat })
			}
		}
	};
}

/**
 * Takes out of a change whatever another device changed since. `isRefused` says that this includes something the user
 * did. Returns null when the chat no longer exists.
 */
async function rebase(
	pending: PendingChatSave,
	conflict: { ids: string[]; details?: boolean }
): Promise<{ save: PendingChatSave; isRefused: boolean } | null> {
	const { p_upserts, p_deletes } = pending.request;
	const isCurrent = ({ id }: { id: string }) => !conflict.ids.includes(id);
	// A new message that already exists was saved before, by a request whose answer never arrived.
	let isRefused = [...p_upserts, ...p_deletes].some(
		(change) => !isCurrent(change) && change.base_iv !== null && !pending.quietIds.includes(change.id)
	);
	const request: ChatSaveRequest = {
		...pending.request,
		p_upserts: p_upserts.filter(isCurrent),
		p_deletes: p_deletes.filter(isCurrent)
	};

	if (conflict.details && pending.baseDetails) {
		const { key } = await getAccess();
		const row = await fetchChatRow(pending.entityId);
		if (!row) return null;
		const read = async (source: EncryptedRow) => toDetails(pending.entityId, await decryptJson(key, source));
		const [base, theirs] = [await read(pending.baseDetails), await read(row)];
		const ours = await read({ encrypted_data: request.p_encrypted_data!, iv: request.p_iv! });
		const merged = mergeDetails(base, ours, theirs, "theirs");
		isRefused ||= (["title", "groupChat"] as const).some(
			(field) => !isSame(ours, base, field) && !isSame(merged, ours, field)
		);
		const encrypted = await encryptJson(
			key,
			chatDetailsToJson(merged, states.get(pending.entityId)?.messageCount ?? 0)
		);
		Object.assign(request, {
			p_encrypted_data: encrypted.encrypted_data,
			p_iv: encrypted.iv,
			p_base_iv: row.iv
		});
	}
	return { save: { ...pending, request }, isRefused };
}
