import { IMAGE_MODELS } from "../constants/ImageModels";

export {
	ImageModelId,
	ImageModelProvider,
	ImagePromptType,
	type ImageModelDefinition,
	type LoraArchitecture
} from "./ImageModels";

export enum ChatModel {
	PRO = "gemini-3.1-pro-preview",
	FLASH = "gemini-3.5-flash",
	FLASH_3_PREV = "gemini-3-flash-preview",
	FLASH_LITE = "gemini-3.1-flash-lite",
	PRO_2_5 = "gemini-2.5-pro",
	FLASH_2_5 = "gemini-2.5-flash",
	FLASH_LITE_2_5 = "gemini-2.5-flash-lite"
}

const GEMINI_TO_OPENROUTER_CHAT_MODEL_IDS = new Map<string, string>([
	[ChatModel.FLASH_LITE, "google/gemini-3.1-flash-lite"],
	[ChatModel.FLASH_3_PREV, "google/gemini-3-flash-preview"],
	[ChatModel.FLASH, "google/gemini-3.5-flash"],
	[ChatModel.FLASH_2_5, "google/gemini-2.5-flash"],
	[ChatModel.FLASH_LITE_2_5, "google/gemini-2.5-flash-lite"],
	[ChatModel.PRO, "google/gemini-3.1-pro-preview"],
	[ChatModel.PRO_2_5, "google/gemini-2.5-pro"]
]);

export type ModelProvider = "gemini" | "openrouter";

export type ReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
// Ascending. "none" is not a level: thinking is turned off with the thinking toggle instead.
export const REASONING_EFFORTS: ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "high";
export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "Extra high",
	max: "Max"
};

export interface ChatModelDefinition {
	id: string;
	label: string;
	premiumLabel?: string;
	provider: ModelProvider;
	// Runs only on the user's own API key and is never offered while the premium endpoint is preferred.
	localOnly?: boolean;
	// Runs only through the premium endpoint and is never offered on the user's own OpenRouter key.
	premiumOnly?: boolean;
	// An OpenRouter model that costs nothing on the user's own key, within OpenRouter's free-model rate limits.
	free?: boolean;
	mega?: boolean;
	modelPickerGroup?: string;
	supportsThinking: boolean;
	requiresThinking?: boolean;
	// Effort levels the model accepts with thinking on, ascending. Unset: thinking is on/off only.
	// Keep in sync with PREMIUM_MODELS in zozo-edge's handle-pro-request-x.
	reasoningEfforts?: ReasoningEffort[];
	supportsTemperature: boolean;
	supportsImageInput: boolean;
	supportsFileInput: boolean;
	supportsImageOutput: boolean;
	outputModalities?: ("text" | "image")[];
	consumesImageCredits?: boolean;
	roleplaySuggestionThinkingCap?: number;
	// ISO 8601 date-time with timezone (e.g. "2026-10-20T00:00:00Z"); from that moment on, the model is no longer offered.
	// Keep in sync with PREMIUM_MODELS in zozo-edge's handle-pro-request-x.
	deprecationDate?: string;
	// Selected in place of this model for users who had it selected when it was deprecated.
	replacementModel?: string;
}

export interface ChatModelAccess {
	hasGeminiAccess: boolean;
	hasOpenRouterAccess: boolean;
	isPremiumEndpointPreferred?: boolean;
}

export const DEFAULT_GEMINI_CHAT_MODEL = ChatModel.FLASH;
export const DEFAULT_OPENROUTER_CHAT_MODEL = "openai/gpt-5.4";
export const DEFAULT_OPENROUTER_NARRATOR_MODEL = DEFAULT_OPENROUTER_CHAT_MODEL;
export const DEFAULT_OPENROUTER_TITLE_MODEL = "z-ai/glm-5";
const UI_DISABLED_CHAT_MODELS = new Set(["openai/gpt-5.4-pro"]);
// Hand-vetted roleplay suggestion models: cheap, fast, structured-JSON capable and never mega.
// Keep in sync with ROLEPLAY_SUGGESTION_MODEL_IDS in zozo-edge's handle-pro-request-x.
const ROLEPLAY_SUGGESTION_MODELS = new Set([
	"google/gemini-3.1-flash-lite",
	"deepseek/deepseek-v4.1-flash-1017",
	"deepseek/deepseek-v4.1-flash-1214",
	"qwen/qwen3.8-flash-next",
	"z-ai/glm-5.4",
	"anthropic/claude-haiku-5.5"
]);

export function requiresThoughtSignaturesInHistory(_model: string): boolean {
	return false;
}

export const GEMINI_CHAT_MODELS: ChatModelDefinition[] = [
	{
		id: ChatModel.FLASH_LITE,
		label: "Gemini 3.1 Flash Lite",
		provider: "gemini",
		localOnly: true,
		mega: false,
		modelPickerGroup: "Flash Lite",
		supportsThinking: true,
		reasoningEfforts: ["minimal", "low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: ChatModel.FLASH,
		label: "Gemini 3.5 Flash",
		provider: "gemini",
		localOnly: true,
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["minimal", "low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: ChatModel.FLASH_3_PREV,
		label: "Gemini 3 Flash Preview",
		provider: "gemini",
		localOnly: true,
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		reasoningEfforts: ["minimal", "low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: ChatModel.PRO,
		label: "Gemini 3.1 Pro Preview",
		provider: "gemini",
		localOnly: true,
		mega: true,
		modelPickerGroup: "Pro",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		roleplaySuggestionThinkingCap: 128,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: ChatModel.PRO_2_5,
		label: "Gemini 2.5 Pro",
		provider: "gemini",
		localOnly: true,
		mega: false,
		modelPickerGroup: "Pro",
		supportsThinking: true,
		requiresThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false,
		deprecationDate: "2026-10-20T00:00:00Z",
		replacementModel: ChatModel.FLASH_3_PREV
	},
	{
		id: ChatModel.FLASH_2_5,
		label: "Gemini 2.5 Flash",
		provider: "gemini",
		localOnly: true,
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: false,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false,
		deprecationDate: "2026-10-20T00:00:00Z"
	},
	{
		id: ChatModel.FLASH_LITE_2_5,
		label: "Gemini 2.5 Flash Lite",
		provider: "gemini",
		localOnly: true,
		mega: false,
		modelPickerGroup: "Flash Lite",
		supportsThinking: false,
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: true,
		supportsImageOutput: false,
		deprecationDate: "2026-10-20T00:00:00Z"
	}
];

function openRouterGeminiVariant(localModelId: ChatModel, openRouterModelId: string): ChatModelDefinition {
	const localModel = GEMINI_CHAT_MODELS.find((model) => model.id === localModelId);
	if (!localModel) throw new Error(`Missing local Gemini model: ${localModelId}`);

	return {
		...localModel,
		id: openRouterModelId,
		label: `${localModel.label} via OpenRouter`,
		premiumLabel: localModel.label,
		provider: "openrouter",
		localOnly: undefined,
		replacementModel:
			localModel.replacementModel && GEMINI_TO_OPENROUTER_CHAT_MODEL_IDS.get(localModel.replacementModel)
	};
}

export const OPENROUTER_CHAT_MODELS: ChatModelDefinition[] = [
	openRouterGeminiVariant(ChatModel.FLASH_LITE, "google/gemini-3.1-flash-lite"),
	openRouterGeminiVariant(ChatModel.FLASH_3_PREV, "google/gemini-3-flash-preview"),
	openRouterGeminiVariant(ChatModel.FLASH, "google/gemini-3.5-flash"),
	openRouterGeminiVariant(ChatModel.FLASH_2_5, "google/gemini-2.5-flash"),
	openRouterGeminiVariant(ChatModel.FLASH_LITE_2_5, "google/gemini-2.5-flash-lite"),
	openRouterGeminiVariant(ChatModel.PRO, "google/gemini-3.1-pro-preview"),
	openRouterGeminiVariant(ChatModel.PRO_2_5, "google/gemini-2.5-pro"),
	{
		id: "google/gemini-3.5-flash-lite",
		label: "Gemini 3.5 Flash Lite",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash Lite",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["minimal", "low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "google/gemini-3.6-flash",
		label: "Gemini 3.6 Flash",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["minimal", "low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false,
		deprecationDate: "2027-01-28T00:00:00Z"
	},
	{
		id: "google/gemini-3.7-flash",
		label: "Gemini 3.7 Flash",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false,
		deprecationDate: "2027-01-28T00:00:00Z"
	},
	{
		id: "google/gemini-3.8-flash",
		label: "Gemini 3.8 Flash",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "google/gemini-4-hydrogen",
		label: "Gemini 4 Hydrogen",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "google/gemini-4-neon",
		label: "Gemini 4 Neon",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "google/gemini-4-carbon",
		label: "Gemini 4 Carbon",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "google/gemini-4-argon",
		label: "Gemini 4 Argon",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-5.4",
		label: "GPT-5.4",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-5.5",
		label: "GPT-5.5",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-5.6-luna",
		label: "GPT-5.6 Luna",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-5.6-sol",
		label: "GPT-5.6 Sol",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-5.6-terra",
		label: "GPT-5.6 Terra",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6-luna",
		label: "GPT-6 Luna",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6-sol",
		label: "GPT-6 Sol",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6-astra",
		label: "GPT-6 Astra",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.1-sol",
		label: "GPT-6.1 Sol",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.1-terra",
		label: "GPT-6.1 Terra",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.1-terra-pro",
		label: "GPT-6.1 Terra Pro",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.2-sol",
		label: "GPT-6.2 Sol",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.2-sol-pro",
		label: "GPT-6.2 Sol Pro",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.2-astra",
		label: "GPT-6.2 Astra",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.2-astra-pro",
		label: "GPT-6.2 Astra Pro",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-6.3-astra",
		label: "GPT-6.3 Astra",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-5.4-pro",
		label: "GPT-5.4 Pro",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		roleplaySuggestionThinkingCap: 128,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-oss-120b",
		label: "GPT-OSS 120B",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		roleplaySuggestionThinkingCap: 128,
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "openai/gpt-5.3-chat",
		label: "GPT-5.3 Chat",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false,
		deprecationDate: "2026-10-08T00:00:00Z"
	},
	{
		id: "openai/gpt-4o",
		label: "GPT-4o",
		provider: "openrouter",
		mega: false,
		supportsThinking: false,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: true,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-sonnet-4.6",
		label: "Claude Sonnet 4.6",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Sonnet",
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-haiku-4.5",
		label: "Claude Haiku 4.5",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Haiku",
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-opus-4.6",
		label: "Claude Opus 4.6",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Opus",
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-opus-4.7",
		label: "Claude Opus 4.7",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Opus",
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-opus-4.8",
		label: "Claude Opus 4.8",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Opus",
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-sonnet-5",
		label: "Claude Sonnet 5",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Sonnet",
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-opus-5",
		label: "Claude Opus 5",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Opus",
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-fable-5",
		label: "Claude Fable 5",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Fable",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-fable-5.1",
		label: "Claude Fable 5.1",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Fable",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-fable-5.2",
		label: "Claude Fable 5.2",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Fable",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-opus-5.5",
		label: "Claude Opus 5.5",
		provider: "openrouter",
		mega: true,
		modelPickerGroup: "Opus",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-sonnet-5.5",
		label: "Claude Sonnet 5.5",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Sonnet",
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "anthropic/claude-haiku-5.5",
		label: "Claude Haiku 5.5",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Haiku",
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
		supportsTemperature: false,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "deepseek/deepseek-v4-pro",
		label: "DeepSeek V4 Pro",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Pro",
		supportsThinking: true,
		reasoningEfforts: ["high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "deepseek/deepseek-v4-flash",
		label: "DeepSeek V4 Flash",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		reasoningEfforts: ["high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "deepseek/deepseek-v4.1-flash",
		label: "DeepSeek V4.1 Flash",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "deepseek/deepseek-v4.1-flash-1017",
		label: "DeepSeek V4.1 Flash 1017",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "deepseek/deepseek-v4.1-flash-1214",
		label: "DeepSeek V4.1 Flash 1214",
		provider: "openrouter",
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "experiential/deepseek-v4.1-flash-uncensored",
		label: "DeepSeek V4.1 Flash Uncensored",
		provider: "openrouter",
		premiumOnly: true,
		mega: false,
		modelPickerGroup: "Flash",
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "google/gemma-4-31b-it",
		label: "Gemma 4 31B",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5",
		label: "GLM 5",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.1",
		label: "GLM 5.1",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.2",
		label: "GLM 5.2",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.3",
		label: "GLM 5.3",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.3-flash",
		label: "GLM 5.3 Flash",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.3-flashx",
		label: "GLM 5.3 FlashX",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.3-flashx-legal",
		label: "GLM 5.3 FlashX Legal",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "experiential/glm-5.3-flash-uncensored",
		label: "GLM 5.3 Flash Uncensored",
		provider: "openrouter",
		premiumOnly: true,
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.3-prime",
		label: "GLM 5.3 Prime",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "z-ai/glm-5.4",
		label: "GLM 5.4",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "inception/mercury-2",
		label: "Mercury 2",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false,
		deprecationDate: "2026-11-08T00:00:00Z"
	},
	{
		id: "inception/mercury-2.5",
		label: "Mercury 2.5",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false,
		deprecationDate: "2026-11-08T00:00:00Z"
	},
	{
		id: "qwen/qwen3.5-397b-a17b",
		label: "Qwen3.5 397B",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.5-plus-02-15",
		label: "Qwen3.5 Plus",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.6-plus",
		label: "Qwen3.6 Plus",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.6-max-preview",
		label: "Qwen3.6 Max Preview",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false,
		deprecationDate: "2026-10-09T00:00:00Z"
	},
	{
		id: "qwen/qwen3.7-plus",
		label: "Qwen3.7 Plus",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.7-max",
		label: "Qwen3.7 Max",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.7-flash",
		label: "Qwen3.7 Flash",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.8-flash",
		label: "Qwen3.8 Flash",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.8-flash-next",
		label: "Qwen3.8 Flash Next",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.8-max-0902",
		label: "Qwen3.8 Max",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["minimal", "low", "medium", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen3.8-max-prime",
		label: "Qwen3.8 Max Prime",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["minimal", "low", "medium", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen4-max",
		label: "Qwen4 Max",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "qwen/qwen4-35b-a3b",
		label: "Qwen4 35B A3B",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "x-ai/grok-4.3",
		label: "Grok 4.3",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "x-ai/grok-4.5",
		label: "Grok 4.5",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "x-ai/grok-4.6",
		label: "Grok 4.6",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "x-ai/grok-4.7",
		label: "Grok 4.7",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "medium", "high", "xhigh"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "moonshotai/kimi-k3",
		label: "Kimi K3",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "moonshotai/kimi-k3.1-pro",
		label: "Kimi K3.1 Pro",
		provider: "openrouter",
		mega: true,
		supportsThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "mistralai/mistral-large-4-0",
		label: "Mistral Large 4",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		reasoningEfforts: ["high"],
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "aion-labs/aion-3.5",
		label: "Aion 3.5",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "aion-labs/aion-3.5-mini",
		label: "Aion 3.5 Mini",
		provider: "openrouter",
		mega: false,
		supportsThinking: true,
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	// OpenRouter's free variants, usable on an own key without credits. localOnly keeps them off the premium
	// endpoint, which does not serve them. Capabilities follow OpenRouter's /api/v1/models listing.
	{
		id: "z-ai/glm-5.3:free",
		label: "GLM 5.3 (free)",
		provider: "openrouter",
		localOnly: true,
		free: true,
		mega: false,
		supportsThinking: true,
		// Same weights as z-ai/glm-5.3, whose reasoning cannot be turned off.
		requiresThinking: true,
		reasoningEfforts: ["low", "high", "max"],
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "nvidia/nemotron-3-ultra-550b-a55b:free",
		label: "Nemotron 3 Ultra (free)",
		provider: "openrouter",
		localOnly: true,
		free: true,
		mega: false,
		// OpenRouter accepts reasoning_effort here but does not list the levels, so thinking is on or off.
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: false,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "google/gemma-4-31b-it:free",
		label: "Gemma 4 31B (free)",
		provider: "openrouter",
		localOnly: true,
		free: true,
		mega: false,
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	},
	{
		id: "openrouter/free",
		label: "Free Models Router",
		provider: "openrouter",
		localOnly: true,
		free: true,
		mega: false,
		// Routes to whichever free model is available, so thinking is on or off without levels.
		supportsThinking: true,
		supportsTemperature: true,
		supportsImageInput: true,
		supportsFileInput: false,
		supportsImageOutput: false
	}
];

export const CHAT_MODELS: ChatModelDefinition[] = [...GEMINI_CHAT_MODELS, ...OPENROUTER_CHAT_MODELS];

const chatModelMap = new Map(CHAT_MODELS.map((model) => [model.id, model]));
const legacyOpenRouterImageModelIds = new Set([
	"google/gemini-2.5-flash-image",
	"google/gemini-3-pro-image-preview",
	"google/gemini-3.1-flash-image-preview",
	"x-ai/grok-imagine-image-quality"
]);
const legacyOpenRouterImageModelIdToImageModelId = new Map([
	["google/gemini-2.5-flash-image", "gemini-2.5-flash-image"],
	["google/gemini-3-pro-image-preview", "gemini-3-pro-image-preview"],
	["google/gemini-3.1-flash-image-preview", "gemini-3.1-flash-image-preview"]
]);

export function getChatModelDefinition(model: string | null | undefined): ChatModelDefinition | undefined {
	if (!model) return undefined;
	return chatModelMap.get(model);
}

export function isKnownChatModel(model: string | null | undefined): boolean {
	return !!getChatModelDefinition(model);
}

export function isGeminiModel(model: string | null | undefined): boolean {
	return getChatModelDefinition(model)?.provider === "gemini";
}

export function isOpenRouterModel(model: string | null | undefined): boolean {
	return (
		!!model &&
		(getChatModelDefinition(model)?.provider === "openrouter" || legacyOpenRouterImageModelIds.has(model))
	);
}

export function modelSupportsThinking(model: string | null | undefined): boolean {
	return getChatModelDefinition(model)?.supportsThinking === true;
}

export function modelRequiresThinking(model: string | null | undefined): boolean {
	return getChatModelDefinition(model)?.requiresThinking === true;
}

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
	return REASONING_EFFORTS.includes(value as ReasoningEffort);
}

// The closest level the model accepts, ties going to the higher one; undefined when it takes no levels.
// Mirrors resolveReasoningEffort in zozo-edge's handle-pro-request-x.
export function resolveReasoningEffort(
	model: string | null | undefined,
	requested: ReasoningEffort
): ReasoningEffort | undefined {
	const rank = (effort: ReasoningEffort) => REASONING_EFFORTS.indexOf(effort);
	const distance = (effort: ReasoningEffort) => Math.abs(rank(effort) - rank(requested));
	const efforts = getChatModelDefinition(model)?.reasoningEfforts ?? [];
	return [...efforts].sort((a, b) => distance(a) - distance(b) || rank(b) - rank(a))[0];
}

export function getRoleplaySuggestionThinkingCap(model: string | null | undefined): number | undefined {
	return getChatModelDefinition(model)?.roleplaySuggestionThinkingCap;
}

// Temperature is always sent: the premium endpoint and OpenRouter drop it for models that do not accept it.
export function modelSupportsTemperature(_model: string | null | undefined): boolean {
	return true;
}

export function isChatModelDeprecated(model: Pick<ChatModelDefinition, "deprecationDate">): boolean {
	if (!model.deprecationDate) return false;
	const deprecatedAt = Date.parse(model.deprecationDate);
	return Number.isFinite(deprecatedAt) && Date.now() >= deprecatedAt;
}

export function getAccessibleChatModels(access: ChatModelAccess): ChatModelDefinition[] {
	return CHAT_MODELS.filter((model) => {
		if (UI_DISABLED_CHAT_MODELS.has(model.id) || isChatModelDeprecated(model)) {
			return false;
		}

		if (model.premiumOnly && !access.isPremiumEndpointPreferred) {
			return false;
		}

		if (access.isPremiumEndpointPreferred && model.localOnly) {
			return false;
		}

		if (model.provider === "gemini") return access.hasGeminiAccess;
		return access.hasOpenRouterAccess;
	});
}

export function getAccessibleRoleplaySuggestionModels(access: ChatModelAccess): ChatModelDefinition[] {
	return getAccessibleChatModels(access).filter((model) =>
		ROLEPLAY_SUGGESTION_MODELS.has(GEMINI_TO_OPENROUTER_CHAT_MODEL_IDS.get(model.id) ?? model.id)
	);
}

export function formatChatModelLabel(
	model: Pick<ChatModelDefinition, "label" | "premiumLabel" | "mega">,
	options: { usePremiumLabel?: boolean } = {}
): string {
	const label = options.usePremiumLabel ? (model.premiumLabel ?? model.label) : model.label;
	return model.mega ? `${label} [MEGA]` : label;
}

export function getPremiumEndpointChatModel(model: string | null | undefined): string | undefined {
	if (!model) return undefined;
	const definition = getChatModelDefinition(model);
	const mappedModel = GEMINI_TO_OPENROUTER_CHAT_MODEL_IDS.get(model);
	if (mappedModel && (definition?.localOnly || !definition)) return mappedModel;
	if (!definition?.localOnly) return model;
	return mappedModel;
}

export function formatOriginModelLabel(originModel: string | null | undefined): string {
	if (!originModel) return "";

	const chatDefinition = getChatModelDefinition(originModel);
	if (chatDefinition) {
		return formatChatModelLabel(chatDefinition);
	}

	const imageModelId = legacyOpenRouterImageModelIdToImageModelId.get(originModel) ?? originModel;
	return IMAGE_MODELS.find((model) => model.id === imageModelId)?.label ?? originModel;
}

export function getDefaultChatModel(access: ChatModelAccess): string {
	if (access.isPremiumEndpointPreferred && access.hasOpenRouterAccess) {
		return getPremiumEndpointChatModel(DEFAULT_GEMINI_CHAT_MODEL) ?? DEFAULT_OPENROUTER_CHAT_MODEL;
	}

	if (access.hasGeminiAccess) {
		return DEFAULT_GEMINI_CHAT_MODEL;
	}

	if (access.hasOpenRouterAccess) {
		return DEFAULT_OPENROUTER_CHAT_MODEL;
	}

	return DEFAULT_GEMINI_CHAT_MODEL;
}

export function getValidChatModel(model: string | null | undefined, access: ChatModelAccess): string {
	const availableModels = getAccessibleChatModels(access);
	const preferredModel = access.isPremiumEndpointPreferred ? getPremiumEndpointChatModel(model) : model;
	if (preferredModel && availableModels.some((candidate) => candidate.id === preferredModel)) {
		return preferredModel;
	}

	const preferredDefinition = getChatModelDefinition(preferredModel);
	if (
		preferredDefinition?.replacementModel &&
		isChatModelDeprecated(preferredDefinition) &&
		availableModels.some((candidate) => candidate.id === preferredDefinition.replacementModel)
	) {
		return preferredDefinition.replacementModel;
	}

	return availableModels[0]?.id ?? getDefaultChatModel(access);
}

export function getValidRoleplaySuggestionModel(model: string | null | undefined, access: ChatModelAccess): string {
	const availableModels = getAccessibleRoleplaySuggestionModels(access);
	const preferredModel = access.isPremiumEndpointPreferred ? getPremiumEndpointChatModel(model) : model;
	if (preferredModel && availableModels.some((candidate) => candidate.id === preferredModel)) {
		return preferredModel;
	}

	return availableModels[0]?.id ?? getDefaultChatModel(access);
}

export function getPreferredNarratorLocalModel(args: {
	geminiApiKey?: string | null;
	openRouterApiKey?: string | null;
}): string {
	if ((args.geminiApiKey || "").trim()) {
		return ChatModel.FLASH;
	}

	if ((args.openRouterApiKey || "").trim()) {
		return DEFAULT_OPENROUTER_NARRATOR_MODEL;
	}

	return ChatModel.FLASH;
}
