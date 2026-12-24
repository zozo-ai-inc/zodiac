import type { BlobReference } from "./BlobReference";
import type { MessageDebugInfo, ReasoningDetailMetadata } from "./Message";

/**
 * A message as the app stores and shows it, whichever provider wrote it. Messages stored up to v1.8.19 have Gemini's
 * shape and are read through convertLegacyMessage().
 *
 * With Cloud Storage on, media and very long signatures are kept in encrypted storage. A BlobReference then stands where
 * the bytes would be; src/utils/blobResolver.ts loads them.
 */
export interface ChatMessage {
	/** Unique within its chat, and never reused. */
	id: string;
	/** Where the message is in its chat. Ties are ordered by id. */
	position: number;
	role: "user" | "assistant";
	content: MessagePart[];
	personalityid?: string;
	/** Not shown: a persona's marker, or a skipped group turn. */
	hidden?: boolean;
	/** The user stopped this reply. */
	interrupted?: boolean;
	/** Which round of an RPG group chat it belongs to. */
	roundIndex?: number;
	/** The model that wrote it. */
	originModel?: string;
	/** Google's search suggestions, as HTML it requires to be shown. */
	grounding?: string;
	debugInfo?: MessageDebugInfo;
	/** Whatever an older or broken message held that has no place here, so nothing is lost. */
	unknown?: unknown;
}

export type MessagePart = TextPart | ReasoningPart | ImagePart | FilePart;

export interface TextPart {
	type: "text";
	text: string;
	/** Google's proof that a Gemini model wrote exactly this text. */
	signature?: string | BlobReference;
}

export interface ReasoningPart {
	type: "reasoning";
	text: string;
	detail?: ReasoningDetailMetadata;
}

/** An image a model made. */
export interface ImagePart {
	type: "image";
	mimeType: string;
	/** Base64, without a data: prefix. */
	data: string | BlobReference;
	/** A sketch from the model's reasoning, shown with it instead of with the answer. */
	fromReasoning?: boolean;
	signature?: string | BlobReference;
}

/** A file the user attached. */
export interface FilePart {
	type: "file";
	name: string;
	mimeType: string;
	size: number;
	lastModified: number;
	data: Blob | BlobReference;
}
