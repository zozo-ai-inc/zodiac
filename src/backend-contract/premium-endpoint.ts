// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Run `npm run sync-backend-contract` to regenerate (maintainers only).

import type { Content, GenerateContentConfig, ThinkingConfig as GeminiThinkingConfig } from "@google/genai";
import type { ReasoningEffort } from "./reasoning-effort";

// What the app sends to the premium endpoint (handle-pro-request) and what comes back. Apps up to v1.8.19 use this shape,
// which borrows Gemini's; later ones use PremiumEndpointV2 below. Error responses are the same for both.
//
// Older apps keep calling the endpoint, so new fields are optional on both sides, in either shape.
export namespace PremiumEndpoint {
    // Sent as JSON, or as form data when there are attachments: then every field but message and chatId is a JSON string
    // and each attachment is a "files" entry.
    export interface Request {
        message: string;
        settings: RequestSettings;
        history: Content[];
        pinnedHistoryIndices?: number[];
        // The local chat id, for usage tracking per chat.
        chatId?: string;
    }

    // reasoningEffort replaces thinkingBudget when present; thinking is still turned on/off with includeThoughts
    export type ThinkingConfig = GeminiThinkingConfig & { reasoningEffort?: ReasoningEffort };

    export interface RequestSettings extends Omit<GenerateContentConfig, "thinkingConfig"> {
        thinkingConfig?: ThinkingConfig;
        model: string;
        streamResponses: boolean;
        // For text that is not a chat reply. generatePurpose says what for; the history is not used.
        generate?: boolean;
        generatePurpose?: "chat_title" | "roleplay_suggestion";
    }

    export interface ResponseImage {
        mimeType: string;
        base64: string;
        thoughtSignature?: string;
    }

    // The answer to a request with streamResponses off, and to every generate request.
    export interface Response {
        requestId: string;
        text: string;
        reasoning: string;
        images: ResponseImage[];
        // Tells this shape from a Gemini response, which older versions of the endpoint returned.
        decensored: true;
        finishReason?: string | null;
    }

    export type ErrorCode =
        | "MESSAGE_TOO_LARGE"
        | "TOO_MANY_ATTACHMENTS"
        | "INVALID_ATTACHMENT_SIZE"
        | "UNSUPPORTED_ATTACHMENT_TYPE"
        | "ATTACHMENT_TYPE_MISMATCH"
        | "ATTACHMENT_TOO_LARGE"
        | "ATTACHMENTS_TOO_LARGE";

    // Any answer with an error status.
    export interface ErrorResponse {
        requestId: string;
        error: string;
        code?: ErrorCode;
        details?: Record<string, unknown>;
        // Credits left, when there are too few for the request.
        remaining?: number;
    }

    // A streamed response opens with the comment ": connected <request id>". Its unnamed events carry chat completion
    // chunks in OpenRouter's format, and these are its named events.
    export interface StreamEvents {
        // Completion chunks follow: "continue" adds to the text so far, "restart" replaces it.
        fallback: { requestId: string; mode: "continue" | "restart"; reason: string };
        // The response failed; "done" still follows.
        error: { message: string };
        done: Record<string, never>;
    }
}

// The endpoint's own shape, for requests with "format": 2.
export namespace PremiumEndpointV2 {
    // Sent as JSON, or as form data when there are attachments: then "request" holds this as a JSON string and each
    // attachment is a "files" entry, which belongs to the last message.
    export interface Request {
        format: 2;
        // What the text is for. Titles and suggestions answer the last message alone. "chat" when left out.
        purpose?: "chat" | "title" | "suggestion";
        // The local chat id, for usage tracking per chat.
        chatId?: string;
        model: string;
        system?: string;
        // The last one is the user's new message.
        messages: Message[];
        stream?: boolean;
        maxOutputTokens?: number;
        temperature?: number;
        reasoning?: { enabled: boolean; effort?: ReasoningEffort };
        webSearch?: boolean;
        responseSchema?: Record<string, unknown>;
    }

    export interface Message {
        role: "user" | "assistant";
        // Kept when older history is trimmed (the persona's own messages).
        pinned?: boolean;
        content: ContentPart[];
    }

    // "data" is base64.
    export type ContentPart =
        | { type: "text"; text: string }
        | { type: "image"; mimeType: string; data: string }
        | { type: "file"; mimeType: string; data: string; name?: string };

    export interface Image {
        mimeType: string;
        data: string;
    }

    // The answer to a request that does not stream.
    export interface Response {
        requestId: string;
        text: string;
        reasoning: string;
        images: Image[];
        // "stop", "length", "blocked", or a provider's own word for something rarer.
        finishReason: string;
    }

    // The events of a streamed response, in the order they come. "end" is last unless there is an "error".
    export interface StreamEvents {
        start: { requestId: string };
        reasoning: { delta: string };
        text: { delta: string };
        image: Image;
        // The response starts over: drop everything received so far.
        restart: Record<string, never>;
        error: { message: string };
        end: { finishReason: string };
    }
}
