// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Run `npm run sync-backend-contract` to regenerate (maintainers only).

import type { ReasoningEffort } from "./reasoning-effort";

// What get-model-catalog serves. Released apps keep reading it, so it only grows: new fields are optional, and
// existing ones keep their name, type and meaning. Apps ignore fields they don't know and skip entries they can't use.

export interface CatalogChatModel {
    id: string;
    label: string;
    // Shown instead of label while the premium endpoint is used.
    premiumLabel?: string;
    // "gemini" models run through the Gemini SDK on the user's own key.
    provider: "gemini" | "openrouter";
    // Runs only on the user's own API key and is never offered while the premium endpoint is preferred.
    localOnly?: boolean;
    // Runs only through the premium endpoint and is never offered on the user's own OpenRouter key.
    premiumOnly?: boolean;
    // An OpenRouter model that costs nothing on the user's own key, within OpenRouter's free-model rate limits.
    free?: boolean;
    // The premium endpoint's id for a "gemini" model.
    premiumModel?: string;
    mega?: boolean;
    modelPickerGroup?: string;
    supportsThinking: boolean;
    requiresThinking?: boolean;
    // Effort levels the model accepts with thinking on, ascending. Unset: thinking is on/off only.
    reasoningEfforts?: ReasoningEffort[];
    supportsTemperature: boolean;
    supportsImageInput: boolean;
    supportsFileInput: boolean;
    supportsImageOutput: boolean;
    outputModalities?: ("text" | "image")[];
    consumesImageCredits?: boolean;
    // Offered for roleplay suggestions.
    roleplaySuggestions?: boolean;
    roleplaySuggestionThinkingCap?: number;
    // ISO 8601 date-time with timezone (e.g. "2026-10-20T00:00:00Z"); from that moment on, the model is no longer offered.
    // A retired model stays listed so that old messages keep their label and saved picks find their replacement.
    deprecationDate?: string;
    // Selected in place of this model for users who had it selected when it was deprecated.
    replacementModel?: string;
}

export interface CatalogChatDefaults {
    // For people on their own Gemini key; its premiumModel is the default on the premium endpoint.
    gemini: string;
    openRouter: string;
    // Small models for side jobs on the user's own key, such as naming a chat.
    geminiUtility: string;
    openRouterUtility: string;
}

export interface CatalogMessageLimits {
    // Per plan, in characters (Unicode code points), on the premium endpoint. A plan without an entry has no limit.
    characterLimits: { [plan in "pro" | "pro_plus" | "max"]?: number };
}

export interface CatalogAttachmentRule {
    label: string;
    // With the leading dot, lowercase.
    extensions: string[];
    // Accepted with these extensions; a file without a known type is accepted by its extension.
    mimeTypes: string[];
    maxBytes: number;
}

export interface CatalogAttachmentLimits {
    maxFiles: number;
    maxBytes: number;
    rules: CatalogAttachmentRule[];
}

export interface CatalogImageModel {
    id: string;
    label: string;
    // Where the model can run: "EDGE" on image credits, the others on the user's own key, in order of preference.
    providers: ("EDGE" | "OPENROUTER" | "GOOGLE")[];
    generation: boolean;
    editing: boolean;
    // Whether prompts are lists of tags or plain sentences.
    promptType: "TAG" | "SEMANTIC";
    // Takes LoRAs trained for this architecture. Unset: takes none.
    loraArchitecture?: string;
    // How many images an edit takes. Unset on models that don't edit.
    maxInputImages?: number;
    // The model's id on OpenRouter, for the "OPENROUTER" provider.
    openRouterModelId?: string;
    // As for chat models: no longer offered from then on, but still listed.
    deprecationDate?: string;
    replacementModel?: string;
}

export interface CatalogLoraBaseModel {
    // Civitai's exact BaseModel string.
    name: string;
    // The image models it works on are the ones with this loraArchitecture.
    architecture: string;
}

export interface ModelCatalog {
    chat: {
        // In offer order: the first one available to a user replaces a saved pick that has no replacementModel.
        models: CatalogChatModel[];
        defaults: CatalogChatDefaults;
    };
    messages: CatalogMessageLimits;
    attachments: CatalogAttachmentLimits;
    images: {
        models: CatalogImageModel[];
        defaults: { generation: string; editing: string };
    };
    loras: { baseModels: CatalogLoraBaseModel[] };
}
