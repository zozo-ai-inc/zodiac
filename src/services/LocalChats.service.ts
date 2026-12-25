/**
 * Chats stored in this browser: one row per chat in `chats`, one row per message in `messages`.
 *
 * Up to v1.8.19 a chat row held all its messages in `content`. Such a chat is converted, in a transaction of its own,
 * when it is first opened or changed, or by convertStoredChats() after startup. Until then it is read as it is, and if
 * converting it fails it simply stays that way.
 */
import { ChatChangeError, type ChatChange, type ChatDetails, type DbChat } from "../types/Chat";
import type { ChatMessage } from "../types/ChatMessage";
import type { ChatRow, MessageRow } from "../types/Db";
import { convertLegacyChatContent } from "../utils/legacyMessage";
import { hasSameContent } from "../utils/messageContent";
import { byPosition, createMessageId } from "../utils/messageIds";
import { db } from "./Db.service";

/**
 * Stands in a converted chat's `content`. A tab that still runs an older version expects an array there, so trying to
 * open, export or add to the chat fails in it instead of showing an empty chat or saving over it. It is also what
 * tells converted chats apart without reading the others' messages, since a string is indexed and messages are not.
 */
export const MESSAGES_MOVED = "This chat was updated by a newer version. Refresh the page to open it.";

const isConverted = (row: ChatRow) => !Array.isArray(row.content);

/** Imports of older versions stored the date of the last change as text. */
function toDate(value: unknown): Date | undefined {
	const date = value ? new Date(value as string | number | Date) : undefined;
	return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

const toDetails = ({ content: _content, lastModified, ...details }: ChatRow): ChatDetails & { id: string } => ({
	...details,
	lastModified: toDate(lastModified)
});

const toMessage = ({ chatId: _chatId, ...message }: MessageRow): ChatMessage => message;

async function readMessages(chatId: string): Promise<ChatMessage[]> {
	const rows = await db.messages
		.where("[chatId+position]")
		.between([chatId, -Infinity], [chatId, Infinity])
		.toArray();
	return rows.map(toMessage).sort(byPosition);
}

/**
 * Moves a chat's messages into their own rows. Must run in a transaction over both tables.
 *
 * A converted chat can hold an array again when a tab of an older version saved it at the same moment. Its messages are
 * then only added to the rows that exist, never used to change or remove any.
 */
async function convertChat(row: ChatRow): Promise<void> {
	const known = new Map((await readMessages(row.id)).map((message) => [message.id, message]));
	const rows: MessageRow[] = [];
	for (const message of convertLegacyChatContent(row.id, row.content as unknown[])) {
		const existing = known.get(message.id);
		if (!existing) rows.push({ ...message, chatId: row.id });
		else if (!hasSameContent(existing, message)) {
			rows.push({ ...message, chatId: row.id, id: createMessageId(), position: message.position + 0.5 });
		}
	}
	await db.messages.bulkPut(rows);
	await db.chats.put({ ...row, content: MESSAGES_MOVED });
}

/** Every chat's details, oldest first, without messages. */
export async function listChats(): Promise<DbChat[]> {
	return (await db.chats.orderBy("timestamp").toArray()).map((row) => ({ ...toDetails(row), content: [] }));
}

/** A chat's details, without its messages. */
export async function getChatDetails(id: string): Promise<DbChat | undefined> {
	const row = await db.chats.get(id);
	return row && { ...toDetails(row), content: [] };
}

export async function getChat(id: string): Promise<DbChat | undefined> {
	try {
		return await db.transaction("rw", db.chats, db.messages, async () => {
			const row = await db.chats.get(id);
			if (!row) return undefined;
			if (!isConverted(row)) await convertChat(row);
			return { ...toDetails(row), content: await readMessages(id) };
		});
	} catch (error) {
		// Out of space, for example. The chat is still whole where it was, so show it from there.
		console.error(`Could not convert chat ${id}`, error);
		const row = await db.chats.get(id);
		if (!row || isConverted(row)) throw error;
		return { ...toDetails(row), content: convertLegacyChatContent(id, row.content as unknown[]) };
	}
}

/** Reads a whole chat without converting it, so it never writes. */
export async function readChat(id: string): Promise<DbChat | undefined> {
	return await db.transaction("r", db.chats, db.messages, async () => {
		const row = await db.chats.get(id);
		if (!row) return undefined;
		const content = isConverted(row)
			? await readMessages(id)
			: convertLegacyChatContent(id, row.content as unknown[]);
		return { ...toDetails(row), content };
	});
}

/** The ids of a chat's messages, without reading the messages: their media makes that slow. */
export async function listMessageIds(chatId: string): Promise<string[]> {
	return await db.transaction("r", db.chats, db.messages, async () => {
		const row = await db.chats.get(chatId);
		if (row && !isConverted(row)) {
			return convertLegacyChatContent(chatId, row.content as unknown[]).map((message) => message.id);
		}
		const range = db.messages.where("[chatId+position]").between([chatId, -Infinity], [chatId, Infinity]);
		return ((await range.primaryKeys()) as unknown as [string, string][]).map(([, id]) => id);
	});
}

/** Returns where the last message of a chat is, or undefined when it has none. */
export async function getLastPosition(chatId: string): Promise<number | undefined> {
	const range = db.messages.where("[chatId+position]").between([chatId, -Infinity], [chatId, Infinity]);
	return (await range.last())?.position;
}

/**
 * Saves a change, touching only the messages it names. `loaded` are the chat's messages as the app last saw them; one
 * that another tab changed since is not overwritten. Returns the messages it added and edited, and the chat's details.
 */
export async function changeChat(
	id: string,
	change: ChatChange,
	loaded: ChatMessage[]
): Promise<{ messages: ChatMessage[]; details: DbChat }> {
	return await db.transaction("rw", db.chats, db.messages, async () => {
		const row = await db.chats.get(id);
		if (!row) throw new ChatChangeError("chat-deleted");
		if (!isConverted(row)) await convertChat(row);

		const seen = new Map(loaded.map((message) => [message.id, message]));
		const assertUnchanged = (stored: MessageRow | undefined) => {
			const known = stored && seen.get(stored.id);
			if (known && !hasSameContent(known, stored)) throw new ChatChangeError("message-changed");
		};

		const edits = change.edit ?? [];
		const current = await db.messages.bulkGet(edits.map((edit) => [id, edit.id]));
		const edited = edits.flatMap((edit, index): ChatMessage[] => {
			const message = current[index];
			if (!edit.onNewerVersion) assertUnchanged(message);
			if (message) return [{ ...edit.change(toMessage(message)), id: edit.id }];
			if (edit.onNewerVersion) return [];
			throw new ChatChangeError("message-changed");
		});
		const saved = [...(change.add ?? []), ...edited];

		const removed = (change.remove ?? []).map((messageId): [string, string] => [id, messageId]);
		(await db.messages.bulkGet(removed)).forEach(assertUnchanged);

		await db.messages.bulkPut(saved.map((message) => ({ ...message, chatId: id })));
		await db.messages.bulkDelete(removed);
		const details = { ...toDetails(row), ...change.details, lastModified: new Date() };
		await db.chats.update(id, { ...change.details, lastModified: details.lastModified });
		return { messages: saved, details: { ...details, content: [] } };
	});
}

/** Stores whole chats, replacing any with the same ids. */
export async function putChats(chats: DbChat[]): Promise<void> {
	await db.transaction("rw", db.chats, db.messages, async () => {
		for (const { content, ...details } of chats) {
			await deleteMessages(details.id);
			await db.messages.bulkPut(content.map((message) => ({ ...message, chatId: details.id })));
			await db.chats.put({ ...details, content: MESSAGES_MOVED });
		}
	});
}

async function deleteMessages(chatId: string): Promise<void> {
	await db.messages.where("[chatId+position]").between([chatId, -Infinity], [chatId, Infinity]).delete();
}

export async function deleteChat(id: string): Promise<void> {
	await db.transaction("rw", db.chats, db.messages, async () => {
		await deleteMessages(id);
		await db.chats.delete(id);
	});
}

export async function deleteAllChats(): Promise<void> {
	await db.transaction("rw", db.chats, db.messages, async () => {
		await db.messages.clear();
		await db.chats.clear();
	});
}

/** Converts every chat still stored in the old way, one at a time so the app stays responsive. */
export async function convertStoredChats(): Promise<void> {
	const converted = new Set(await db.chats.where("content").equals(MESSAGES_MOVED).primaryKeys());
	for (const id of await db.chats.toCollection().primaryKeys()) {
		if (!converted.has(id)) await getChat(id).catch((error) => console.error(`Could not read chat ${id}`, error));
	}
}
