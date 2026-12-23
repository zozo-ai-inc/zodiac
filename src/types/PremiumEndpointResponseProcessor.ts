import type { GeneratedImage, Message } from "./Message";
import type { PremiumEndpoint } from "./PremiumEndpoint";

export type PremiumEndpointFallback = Partial<PremiumEndpoint.StreamEvents["fallback"]> & { hasJsonSchema?: boolean };

export type PremiumEndpointAbortMode = "throw" | "return";

export type PremiumEndpointCallbacks = {
	onFallbackStart?: (args?: PremiumEndpointFallback) => void;
	onRequestId?: (requestId: string) => void;
	onText?: (args: { delta: string; text: string }) => void | Promise<void>;
	onThinking?: (args: { delta: string; thinking: string }) => void | Promise<void>;
	onGrounding?: (args: { renderedContent: string }) => void;
	onImage?: (image: GeneratedImage) => void;
};

export type PremiumEndpointProcessArgs = {
	signal?: AbortSignal;
	abortMode: PremiumEndpointAbortMode;
	includeThoughts: boolean;
	useSkipThoughtSignature: boolean;
	skipThoughtSignatureValidator: string;
	throwOnBlocked: (finishReason: unknown) => boolean;
	onBlocked: (args: { finishReason: unknown; finishMessage?: unknown }) => never;
	callbacks?: PremiumEndpointCallbacks;
};

export type PremiumEndpointProcessResult = {
	requestId?: string;
	text: string;
	thinking: string;
	textSignature?: string;
	finishReason?: unknown;
	groundingContent: string;
	images: GeneratedImage[];
	responseParts: Message["parts"];
	wasAborted: boolean;
	wasFallbackMode: boolean;
};
