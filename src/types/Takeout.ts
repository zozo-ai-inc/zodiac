import type { JsonMessage } from "../utils/messageJson";
import type { Chat, ChatDetails, DbChat } from "./Chat";
import type { DbPersonality } from "./Personality";

export type TakeoutCategory =
	| "chats"
	| "media"
	| "personas"
	| "settings"
	| "themes"
	| "loras"
	| "pins"
	| "roleplay"
	| "apiKeys";

export type TakeoutSource = "local" | "cloud";
export type TakeoutDestination = "local" | "cloud";
export type TakeoutConflictResolution = "copy" | "overwrite";

/** A message as JSON, with its media as base64. */
export type TakeoutMessage = JsonMessage & { id: string; position: number };

export type TakeoutChat = Omit<ChatDetails, "lastModified"> & {
	id?: string;
	content: TakeoutMessage[];
	lastModified?: string;
};

/** A chat read from a file of any version. Without an id it can only be imported as a new chat. */
export interface ImportedChat extends Chat {
	id?: string;
	/** How many attachments and images the file refers to but does not contain. */
	lostMedia: number;
}

export interface TakeoutPayload {
	chats?: TakeoutChat[];
	personas?: DbPersonality[];
	settings?: Record<string, string>;
}

/** What an import file holds, converted to the current message format. */
export interface ImportPayload extends Omit<TakeoutPayload, "chats"> {
	chats?: ImportedChat[];
}

export interface TakeoutCounts {
	chats: number;
	messages: number;
	personas: number;
	attachments: number;
	generatedImages: number;
	settings: number;
	themes: number;
	loras: number;
	pins: number;
	roleplay: number;
	apiKeys: number;
}

export interface TakeoutMissingMedia {
	chat: string;
	count: number;
}

export interface TakeoutManifest {
	categories: TakeoutCategory[];
	omittedCategories: TakeoutCategory[];
	counts: TakeoutCounts;
	mediaBytes: number;
	apiKeysIncluded: boolean;
	missingMedia?: TakeoutMissingMedia[];
}

export interface TakeoutDocument {
	format: string;
	schemaVersion: number;
	appVersion: string;
	exportedAt: string;
	source: TakeoutSource;
	manifest: TakeoutManifest;
	payload: TakeoutPayload;
	integrity: {
		algorithm: "SHA-256";
		digest: string;
	};
}

export interface ParsedTakeout {
	kind: "unified" | "legacy";
	categories: TakeoutCategory[];
	payload: ImportPayload;
	manifest?: TakeoutManifest;
}

export interface TakeoutImportPlan {
	chats: DbChat[];
	personas: DbPersonality[];
	settings: Record<string, string>;
	chatIdMap: Record<string, string>;
	personaIdMap: Record<string, string>;
	conflicts: {
		chats: number;
		personas: number;
		roleplay: number;
	};
	skipped: {
		chats: number;
		personas: number;
		roleplay: number;
	};
	warnings: string[];
}
