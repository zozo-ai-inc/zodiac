import type { ReasoningEffort } from "./Models";
import type { ReasoningDetailFormat } from "./OpenRouterTypes";

export interface ReasoningDetailMetadata {
	type?: string;
	id?: string | null;
	format?: ReasoningDetailFormat;
	index?: number;
	signature?: string | null;
	[key: string]: unknown;
}

export type MessageDebugMode = "normal" | "image_generation" | "image_editing";

export interface MessageDebugInfo {
	mode: MessageDebugMode;
	premiumEndpointEnabled: boolean;
	requestSlug?: string;
	requestSlugs?: string[];
	chatSettings: {
		model: string;
		maxOutputTokens: number;
		temperature: number;
		streamResponses: boolean;
		thinkingEnabled: boolean;
		reasoningEffort: ReasoningEffort;
	};
	modeSettings?: {
		requestModel?: string;
		imageModel?: string;
		imageEditingModel?: string;
	};
}

export interface RepliesState {
	/** The chats a reply is being generated in, with what stops it. */
	generating: ReadonlyMap<string, AbortController>;
	/** The chats a message is being sent in. A second one is refused until the first is done. */
	sending: ReadonlySet<string>;
}

export interface ComposerState {
	isWebSearchEnabled: boolean;
	/** Generate or edit an image instead of asking for a reply. */
	imageMode: "generation" | "editing" | null;
	attachments: ReadonlyArray<File>;
}
