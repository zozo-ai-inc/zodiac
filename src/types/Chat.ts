import type { ChatMessage } from "./ChatMessage";

export type ChatSortMode = "created_at" | "last_interaction" | "alphabetical";

export type GroupChatMode = "dynamic" | "rpg";

export interface GroupChatDynamicSettings {
	/**
	 * Per-persona caps for automated messages between user inputs. Resets when
	 * the user sends a message. Keys are persona IDs.
	 */
	maxMessageGuardById?: Record<string, number>;
	/** Legacy single-value cap (read-only fallback for old chats). */
	maxMessageGuard?: number;
	/**
	 * If true, participants (and the user) can force a response by mentioning
	 * a participant using @<uuid>.
	 */
	allowPings: boolean;
}

export interface GroupChatRpgSettings {
	turnOrder: string[]; //personality ids in order
	scenarioPrompt?: string;
	narratorEnabled?: boolean;
}

export interface GroupChatConfig {
	mode: GroupChatMode;
	participantIds: string[]; //max 5
	rpg?: GroupChatRpgSettings;
	dynamic?: GroupChatDynamicSettings;
}

/** Everything about a chat except its messages. */
export interface ChatDetails {
	title: string;
	timestamp: number; // creation date
	// last interaction timestamp; should remain separate from creation timestamp
	lastModified?: Date;

	// Optional group chat metadata. Absent => single chat.
	groupChat?: GroupChatConfig;
}

export interface Chat extends ChatDetails {
	/** In order. A list of chats leaves it empty, and an open chat may only have its latest messages loaded. */
	content: ChatMessage[];
}

export interface DbChat extends Chat {
	id: string;
}

export interface ChatsState {
	/** Details of all chats by id, as last read or saved. */
	chats: ReadonlyMap<string, DbChat>;
	currentChatId: string | null;
	/** The open chat while its messages are being read. */
	loadingChatId: string | null;
	sortMode: ChatSortMode;
}

export interface MessageEdit {
	id: string;
	/** Gets the message as it is stored now and returns it changed, without modifying it. */
	change: (current: ChatMessage) => ChatMessage;
	/**
	 * Applies the change also when another device changed the message since this one read it. For changes that don't
	 * replace anything the user wrote, such as the reply that fills a placeholder. If the message was deleted meanwhile,
	 * it stays deleted and the rest of the change is saved.
	 */
	onNewerVersion?: boolean;
}

/** Changes to a chat that are saved together or not at all. */
export interface ChatChange {
	add?: ChatMessage[];
	edit?: MessageEdit[];
	remove?: string[];
	details?: Partial<Pick<ChatDetails, "title" | "groupChat">>;
}

/** A change that was refused because of something another device or tab did. The message is shown to the user. */
export class ChatChangeError extends Error {
	constructor(readonly reason: "chat-deleted" | "message-changed") {
		super(
			reason === "chat-deleted"
				? "This chat was deleted on another device or in another tab."
				: "This message was changed on another device or in another tab."
		);
		this.name = "ChatChangeError";
	}
}
