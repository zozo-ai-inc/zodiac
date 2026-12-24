import type { DbChat } from "../types/Chat";
import { hasSameContent } from "./messageContent";
import { byPosition } from "./messageIds";

/**
 * Combines two versions of a chat that went on separately. Nothing is removed: where both have a message, the version of
 * the chat that changed last wins, and `existing` when neither did.
 */
export function mergeChats(existing: DbChat, incoming: DbChat): DbChat {
	const changedAt = (chat: DbChat) => chat.lastModified?.getTime() ?? 0;
	const [older, newer] = changedAt(incoming) > changedAt(existing) ? [existing, incoming] : [incoming, existing];
	const messages = new Map(older.content.map((message) => [message.id, message]));
	for (const message of newer.content) {
		const other = messages.get(message.id);
		// Media can be missing from one of them, which hasSameContent cannot tell, so what is already here stays.
		if (other && older === existing && hasSameContent(other, message)) continue;
		messages.set(message.id, message);
	}
	return { ...newer, content: [...messages.values()].sort(byPosition) };
}
