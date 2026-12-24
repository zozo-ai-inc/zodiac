import { v3 as uuidFromName, v4 as uuid, validate as isUuid } from "uuid";

/** For chats whose own id is not a UUID, which imports allow. */
const NAMESPACE = "8a0c1f6e-5b0e-4c55-9b7e-2f7d3c1f9a40";

export const createMessageId = (): string => uuid();

/**
 * The id of a message stored before messages had one, from its place in the chat. Every device, and the database when it
 * copies a synced chat (synced_message_id in the backend), arrives at the same id without having to agree on it first.
 */
export function legacyMessageId(chatId: string, index: number): string {
	return uuidFromName(String(index), isUuid(chatId) ? chatId : uuidFromName(chatId, NAMESPACE));
}

/**
 * The position after the last message a device knows of. It uses the time in milliseconds, so messages two devices add
 * to one chat line up by when they were sent; a slow clock still never puts a reply above what it replies to. Messages
 * from before positions existed have their old index, which any time is larger than.
 */
export function positionAfter(last: number | undefined): number {
	return Math.max(Date.now(), last === undefined ? 0 : Math.floor(last) + 1);
}

/** The position between two neighbours. Splitting one gap about ten times over would exhaust it; ids then break the tie. */
export function positionBetween(before: number | undefined, after: number | undefined): number {
	if (after === undefined) return positionAfter(before);
	return before === undefined ? after - 1 : (before + after) / 2;
}

export function byPosition(a: { id: string; position: number }, b: { id: string; position: number }): number {
	return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
