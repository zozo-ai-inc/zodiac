/**
 * Chats in Cloud Sync: one encrypted row per chat with its details, and one per message.
 *
 * A chat is in `message_format` 2 while its messages are where versions up to v1.8.19 keep them, one row per position
 * in `user_synced_messages`. The first change made here moves it to format 3, one row per message id in
 * `user_synced_chat_messages`, which the database does itself by copying the encrypted rows. Until then the messages
 * are read from where they are and given the same ids the database will give them.
 *
 * Every write names the version of each message it changes. A row's `iv` is random for every encryption, so it serves as
 * that version. Another device's newer version is never overwritten without the change saying so.
 */
import { isBlobReference, type BlobReference } from "../types/BlobReference";
import { ChatChangeError, type ChatChange, type DbChat } from "../types/Chat";
import type { ChatMessage, MessagePart } from "../types/ChatMessage";
import type { Json } from "../types/database.types";
import { convertLegacyChatContent } from "../utils/legacyMessage";
import { hasSameContent } from "../utils/messageContent";
import { byPosition, legacyMessageId } from "../utils/messageIds";
import { messageFromJson, messageToJson } from "../utils/messageJson";
import * as blobStore from "./BlobStore.service";
import * as crypto from "./Crypto.service";
import { getCurrentUser, supabase } from "./Supabase.service";
import { canUpload, notifyIfSyncQuotaExceeded } from "./Sync.service";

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
	/** Messages kept in the chat's own row, as the first version of Cloud Sync did, until the chat is next saved. */
	inlineContent?: unknown[];
}

/** Where a page of messages ended; the next page has the ones before it. */
export type OlderMessages = Pick<ChatMessage, "id" | "position">;

interface Upsert {
	message: ChatMessage;
	/** The version this replaces. Absent for a new message. */
	previous?: ChatMessage;
}

type SaveResult =
	| { status: "saved"; stored: ChatMessage[] }
	| { status: "missing" }
	| { status: "conflict"; ids: string[] };

const states = new Map<string, ChatState>();
/** The stored version of each message read or saved here. Messages are never modified, so it stays true. */
const versions = new WeakMap<ChatMessage, string>();

export function clearCache(): void {
	states.clear();
}

async function getAccess(): Promise<{ userId: string; key: CryptoKey }> {
	const user = canUpload() ? await getCurrentUser() : null;
	const key = crypto.getCachedKey();
	if (!user || !key) throw new Error("Cloud Sync is locked. Unlock it and try again.");
	return { userId: user.id, key };
}

const decryptJson = async (key: CryptoKey, row: { encrypted_data: string; iv: string }): Promise<any> =>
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
		if (error) throw new Error(`Failed to read synced chats: ${error.message}`);
		if (data.length === 0) return rows;
		rows.push(...data);
	}
}

/** Decrypts a chat's details. Its messages are loaded separately. */
export async function readChatRow(row: ChatRow): Promise<DbChat> {
	const key = crypto.getCachedKey();
	if (!key) throw new Error("Cloud Sync is locked. Unlock it and try again.");
	const json = await decryptJson(key, row);
	const inlineContent = Array.isArray(json?.content) ? json.content : undefined;
	states.set(row.id, {
		format: row.message_format,
		messageCount: typeof json?.messageCount === "number" ? json.messageCount : (inlineContent?.length ?? 0),
		inlineContent
	});
	return {
		id: row.id,
		title: typeof json?.title === "string" ? json.title : "",
		timestamp: typeof json?.timestamp === "number" ? json.timestamp : Date.now(),
		lastModified: json?.lastModified ? new Date(json.lastModified) : undefined,
		groupChat: json?.groupChat,
		content: []
	};
}

/** Every chat's details, or null when they could not be read, which is different from having none. */
export async function listChats(): Promise<DbChat[] | null> {
	try {
		const rows = (await fetchChatRows()).filter((row) => !row.deleted);
		const results = await Promise.allSettled(rows.map(readChatRow));
		return results.flatMap((result) => {
			if (result.status === "fulfilled") return result.value;
			console.error("Failed to decrypt a synced chat", result.reason);
			return [];
		});
	} catch (error) {
		console.error("Failed to list synced chats", error);
		return null;
	}
}

/** A chat's details as they are now, or null when the chat does not exist. */
export async function getChat(chatId: string): Promise<DbChat | null> {
	const { userId } = await getAccess();
	const { data, error } = await supabase
		.from("user_synced_chats")
		.select("id, encrypted_data, iv, deleted, message_format")
		.eq("user_id", userId)
		.eq("id", chatId)
		.eq("deleted", false)
		.maybeSingle();
	if (error) throw new Error(`Failed to read synced chat: ${error.message}`);
	return data ? await readChatRow(data) : null;
}

/** Released versions parse this too, so its fields keep their names. */
function chatDetailsToJson(chat: DbChat, messageCount: number): string {
	return JSON.stringify({
		syncVersion: 2,
		id: chat.id,
		title: chat.title,
		timestamp: chat.timestamp,
		lastModified: chat.lastModified ?? null,
		groupChat: chat.groupChat,
		messageCount
	});
}

// ── Reading messages ────────────────────────────────────────────────────────

/** A chat never goes back to format 2, but another device can move it to 3 at any time. */
async function getState(chatId: string): Promise<ChatState> {
	const known = states.get(chatId);
	if (known?.format === 3) return known;
	if (!(await getChat(chatId))) throw new ChatChangeError("chat-deleted");
	return states.get(chatId)!;
}

async function readMessageRow(
	key: CryptoKey,
	row: { id: string; position: number; encrypted_data: string; iv: string }
): Promise<ChatMessage> {
	const message = messageFromJson(await decryptJson(key, row), row.id, row.position);
	versions.set(message, row.iv);
	return message;
}

/**
 * Loads the messages before a point in a chat, or its latest ones, in order. A message that cannot be decrypted is left
 * out, or fails the call when `requireAll` is set.
 */
export async function loadMessages(
	chatId: string,
	options: { before?: OlderMessages; limit?: number; signal?: AbortSignal; requireAll?: boolean } = {}
): Promise<{ messages: ChatMessage[]; older: OlderMessages | null }> {
	const { limit = Infinity, signal, requireAll } = options;
	const { userId, key } = await getAccess();
	const { format, inlineContent } = await getState(chatId);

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
	const rows: Array<OlderMessages & { encrypted_data: string; iv: string }> = [];
	while (rows.length <= limit) {
		const size = Math.min(READ_PAGE_SIZE, limit + 1 - rows.length);
		const { rows: page, error } = await fetchPage(rows.at(-1) ?? options.before, size);
		isAborted(signal);
		if (error || !page) throw new Error(`Failed to read synced messages: ${error?.message}`);
		rows.push(...page);
		if (page.length < size) break;
	}
	const older = rows.length > limit ? rows[limit - 1] : null;

	const results = await Promise.allSettled(rows.slice(0, limit).map((row) => readMessageRow(key, row)));
	isAborted(signal);
	const messages = results.flatMap((result) => {
		if (result.status === "fulfilled") return result.value;
		console.error(`Failed to decrypt a message of chat ${chatId}`, result.reason);
		if (requireAll) throw new Error("Not all messages of this chat could be read.");
		return [];
	});
	messages.reverse();

	if (inlineContent && !older && !options.before) {
		const stored = new Set(rows.map((row) => row.id));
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
	if (error) throw new Error(`Failed to read synced messages: ${error.message}`);
	return await Promise.all(data.map((row) => readMessageRow(key, row)));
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
	options: { media?: boolean; signal?: AbortSignal } = {}
): Promise<ChatMessage[]> {
	const { messages } = await loadMessages(chatId, { signal: options.signal, requireAll: true });
	return options.media ? await loadMedia(messages) : messages;
}

// ── Writing ─────────────────────────────────────────────────────────────────

/**
 * Sends a change in as many requests as its size needs. Each is saved whole or not at all. Details go with the last one,
 * unless the chat has yet to be created.
 */
async function save(args: {
	chatId: string;
	details?: DbChat;
	create?: boolean;
	upserts: Upsert[];
	deletes?: ChatMessage[];
}): Promise<SaveResult> {
	const { chatId, details, create, upserts } = args;
	const { key } = await getAccess();
	const encrypt = async (json: string) => {
		const { ciphertext, iv } = await crypto.encrypt(key, json);
		return { encrypted_data: crypto.toHex(ciphertext), iv: crypto.toHex(iv) };
	};

	const stored: ChatMessage[] = [];
	let isFirst = true;
	let deletes = (args.deletes ?? []).map((message) => ({ id: message.id, base_iv: versions.get(message) ?? null }));
	let batch: Array<{ row: Record<string, unknown>; message: ChatMessage }> = [];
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
		const writesDetails = details && (create ? isFirst : isLast);
		const encryptedDetails = writesDetails
			? await encrypt(chatDetailsToJson(details, states.get(chatId)?.messageCount ?? 0))
			: null;
		const { data, error } = await supabase.rpc("save_synced_chat", {
			p_chat_id: chatId,
			...(encryptedDetails
				? { p_encrypted_data: encryptedDetails.encrypted_data, p_iv: encryptedDetails.iv }
				: {}),
			p_create: !!create && isFirst,
			p_upserts: batch.map(({ row }) => row) as Json,
			p_deletes: deletes as Json
		});
		if (error) {
			// Only the database's own errors have a code. After any other, the change may have been saved all the same, and
			// its messages would point to media that is gone.
			if (!error.code) uploadedBlobIds = [];
			await notifyIfSyncQuotaExceeded(error);
			throw new Error(`Couldn't save this chat to Cloud Sync: ${error.message}`, { cause: error });
		}
		const result = data as { status: "saved" } | { status: "missing" } | { status: "conflict"; ids: string[] };
		if (result.status !== "saved") return result;

		states.set(chatId, {
			messageCount: 0,
			...states.get(chatId),
			format: 3,
			...(writesDetails ? { inlineContent: undefined } : {})
		});
		for (const { row, message } of batch) {
			versions.set(message, row.iv as string);
			stored.push(message);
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
			const encrypted = await encrypt(JSON.stringify(json));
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
 * first. Returns the messages that were added and edited, as they are stored.
 */
export async function changeChat(
	chatId: string,
	change: ChatChange,
	loaded: ChatMessage[],
	details?: DbChat
): Promise<ChatMessage[]> {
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

	for (let attempt = 0; ; attempt++) {
		const upserts: Upsert[] = (change.add ?? []).map((message) => ({ message }));
		for (const edit of edits) {
			const previous = current.get(edit.id);
			if (previous) upserts.push({ message: { ...edit.change(previous), id: edit.id }, previous });
			else if (!edit.onNewerVersion) throw new ChatChangeError("message-changed");
		}
		const deletes = (change.remove ?? []).flatMap((id) => current.get(id) ?? []);

		const result = await save({ chatId, details, upserts, deletes });
		if (result.status === "missing") throw new ChatChangeError("chat-deleted");
		if (result.status === "saved") {
			const kept = blobIdsOf(result.stored);
			const replaced = blobIdsOf([...upserts.flatMap(({ previous }) => previous ?? []), ...deletes]);
			deleteBlobs([...replaced].filter((blobId) => !kept.has(blobId)));
			return result.stored;
		}

		const canReapply = result.ids.every((id) => edits.some((edit) => edit.id === id && edit.onNewerVersion));
		if (!canReapply || attempt >= MAX_REAPPLIES) throw new ChatChangeError("message-changed");
		for (const id of result.ids) current.delete(id);
		for (const message of await loadMessagesById(chatId, result.ids)) current.set(message.id, message);
	}
}

/** Stores a chat that is not in the cloud yet. Nothing of it stays there when that fails. */
export async function createChat(chat: DbChat): Promise<ChatMessage[]> {
	states.delete(chat.id);
	try {
		const result = await save({
			chatId: chat.id,
			details: chat,
			create: true,
			upserts: chat.content.map((message) => ({ message }))
		});
		if (result.status !== "saved") throw new Error("This chat is already in Cloud Sync.");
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
	const stored = new Map(messages.map((message) => [message.id, message]));
	const wins = options.replace || (chat.lastModified?.getTime() ?? 0) > (existing.lastModified?.getTime() ?? 0);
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
	if (wins || hasChanges) await changeChat(chat.id, change, messages, wins ? chat : existing);
}

export async function deleteChat(chatId: string): Promise<void> {
	// The references to its media are inside its messages, so they have to be read while those exist.
	const blobIds = await loadMessages(chatId).then(
		({ messages }) => blobIdsOf(messages),
		(error) => {
			console.warn("Could not look up a deleted chat's media, which is kept", error);
			return new Set<string>();
		}
	);
	const { error } = await supabase.rpc("delete_synced_chat", { p_chat_id: chatId });
	if (error) throw new Error(`Failed to delete synced chat: ${error.message}`);
	states.delete(chatId);
	deleteBlobs(blobIds);
}
