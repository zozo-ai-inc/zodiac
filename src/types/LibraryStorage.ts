import type { ChatChange, DbChat } from "./Chat";
import type { ChatMessage } from "./ChatMessage";
import type { DbPersonality } from "./Personality";

/** Where a page of messages ended; the next page has the ones before it. */
export type OlderMessages = Pick<ChatMessage, "id" | "position">;

export interface LoadedPage {
	/** In order. */
	messages: ChatMessage[];
	/** Where to continue from; null once the chat's first message is here. */
	older: OlderMessages | null;
}

export interface LibraryImport {
	chats: DbChat[];
	personas: DbPersonality[];
	settings: Record<string, string>;
}

/** What an import saved. `errors` has a sentence for the user about each thing that could not be. */
export interface ImportOutcome {
	chats: DbChat[];
	personas: DbPersonality[];
	savedSettings: boolean;
	errors: string[];
}

/**
 * Where the user's chats, messages and personas are kept: on this device, or encrypted in the cloud. getStorage() in
 * Storage.service.ts says which of the two is in use, and nothing else needs to know.
 *
 * Every method throws when it cannot do its job, with a message that can be shown to the user, so a failed read is
 * never mistaken for an empty library. While the cloud is locked, its library reads as empty and refuses changes.
 */
export interface LibraryStorage {
	/** For what a takeout file says about its origin, and for naming the place to the user. Never branch on it. */
	readonly kind: "local" | "cloud";
	/** Whether to keep a closed chat's messages in memory, because reading them again means a download. */
	readonly keepsClosedChats: boolean;

	/** Every chat's details, without messages. */
	listChats(): Promise<DbChat[]>;
	/** A chat's details as they are now, without messages. */
	getChat(id: string): Promise<DbChat | undefined>;
	/** The messages before a point in a chat, or its latest ones. May return more than `limit`. */
	loadMessages(
		chatId: string,
		options?: { before?: OlderMessages; limit?: number; signal?: AbortSignal }
	): Promise<LoadedPage>;
	/** All of a chat's messages for a file that has to work on its own, with `media` as bytes instead of references. */
	loadCompleteMessages(chatId: string, options?: { media?: boolean; signal?: AbortSignal }): Promise<ChatMessage[]>;
	/** Where the last message of a chat is, or undefined when it has none. */
	getLastPosition(chatId: string): Promise<number | undefined>;
	/** Stores a new chat, all of it or nothing. Returns its messages as they are stored. */
	createChat(chat: DbChat): Promise<ChatMessage[]>;
	/**
	 * Saves a change, all of it or nothing. `loaded` are the chat's messages as the app last saw them: one that changed
	 * since is not overwritten, and the change is refused with a ChatChangeError. Returns the messages that were added
	 * and edited, as they are stored, and the chat's details.
	 */
	changeChat(
		id: string,
		change: ChatChange,
		loaded: ChatMessage[]
	): Promise<{ messages: ChatMessage[]; details: DbChat }>;
	deleteChat(id: string): Promise<void>;

	listPersonas(): Promise<DbPersonality[]>;
	getPersona(id: string): Promise<DbPersonality | undefined>;
	/** Stores a persona, replacing the one with its id. */
	savePersona(persona: DbPersonality, options?: { isNew?: boolean }): Promise<void>;
	deletePersona(id: string): Promise<void>;

	/** Throws, saying why, when a complete copy cannot be made right now. */
	assertReadyForExport(): void;
	/** The settings a takeout may carry. */
	readSettings(): Promise<Record<string, string>>;
	/** Stores whole chats, personas and settings, replacing the ones with the same ids. */
	importLibrary(
		library: LibraryImport,
		onProgress?: (completed: number, total: number, message: string) => void
	): Promise<ImportOutcome>;
}
