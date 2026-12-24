import type { ReasoningEffort } from "./Models";
import type { ReasoningDetailMetadata } from "./Message";

export type GenerateProvider = "premium" | "openrouter" | "gemini";

/** Something Google signed. Only Google can check it, so it is only ever sent back to a Gemini model. */
type Signed = { signature?: string };

/** What a model is sent, with media already loaded. */
export type RequestPart =
	| ({ type: "text"; text: string } & Signed)
	| ({ type: "image"; mimeType: string; data: string } & Signed)
	| { type: "file"; mimeType: string; data: string; name?: string };

export interface RequestMessage {
	role: "user" | "assistant";
	/** Kept when the premium endpoint trims older history. */
	pinned?: boolean;
	content: RequestPart[];
}

/** What a model answered. `data` is base64. */
export type ReplyPart =
	| ({ type: "text"; text: string } & Signed)
	| { type: "reasoning"; text: string; detail?: ReasoningDetailMetadata }
	| ({ type: "image"; mimeType: string; data: string; fromReasoning?: boolean } & Signed);

export type ReplyImage = Extract<ReplyPart, { type: "image" }>;

export interface GenerateRequest {
	provider: GenerateProvider;
	model: string;
	/** Titles and suggestions are one-shot helpers; the premium endpoint bills and routes them differently. */
	purpose: "chat" | "title" | "suggestion";
	system?: string;
	history?: RequestMessage[];
	prompt: {
		text: string;
		files?: File[];
		/** Images to edit. */
		images?: Array<{ mimeType: string; data: string }>;
	};
	/** The local chat id, which the premium endpoint uses to follow one chat's requests. */
	chatId?: string;
	stream?: boolean;
	maxOutputTokens?: number;
	temperature?: number;
	thinking?: {
		enabled: boolean;
		effort: ReasoningEffort;
		/** Limits a Gemini model that cannot turn thinking off. */
		tokenCap?: number;
	};
	webSearch?: boolean;
	responseSchema?: { name: string; schema: Record<string, unknown> };
	/** Asks for an image and nothing else. */
	imageOnly?: boolean;
	signal?: AbortSignal;
	/** Runs once the provider names the request, also when it then fails. */
	onRequestId?: (requestId: string) => void;
	/** Runs after every change while the reply streams in, with everything received so far. */
	onUpdate?: (reply: GenerateReply) => void | Promise<void>;
}

export interface GenerateReply {
	content: ReplyPart[];
	/** The text parts joined. */
	text: string;
	/** The reasoning parts joined. */
	reasoning: string;
	/** Google's search suggestions, as HTML it requires to be shown. */
	grounding: string;
	finishReason?: "stop" | "length" | "blocked" | "other";
	/** The provider's own words for why it blocked the reply. */
	blockReason?: string;
}
