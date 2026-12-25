import type { Dexie, EntityTable, Table } from "dexie";
import type { ChatDetails } from "./Chat";
import type { ChatMessage } from "./ChatMessage";
import type { PendingSave } from "./PendingSave";
import type { DbPersonality } from "./Personality";

export interface ChatRow extends ChatDetails {
	id: string;
	/** The messages of a chat that has not been converted yet, or MESSAGES_MOVED (see LocalChats.service.ts). */
	content: unknown;
}

export interface MessageRow extends ChatMessage {
	chatId: string;
}

export interface Db extends Dexie {
	chats: EntityTable<ChatRow, "id">;
	/** One row per message, keyed by [chatId, id]. */
	messages: Table<MessageRow, [string, string]>;
	/** Changes that wait to be uploaded to Cloud Storage, see PendingSaves.service.ts. */
	pendingSaves: EntityTable<PendingSave, "id">;
	personalities: EntityTable<DbPersonality, "id">;
	personalities_uuid?: EntityTable<DbPersonality, "id">;
}
