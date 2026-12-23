import { BUNDLED_MODEL_CATALOG } from "../backend-contract/bundled-model-catalog";
import type { CatalogChatModel, ModelCatalog } from "../backend-contract/model-catalog";
import {
	isReasoningEffort,
	nearestReasoningEffort,
	REASONING_EFFORTS,
	type ReasoningEffort
} from "../backend-contract/reasoning-effort";
import { IMAGE_MODELS } from "../constants/ImageModels";

export {
	ImageModelId,
	ImageModelProvider,
	ImagePromptType,
	type ImageModelDefinition,
	type LoraArchitecture
} from "./ImageModels";

export type { ReasoningEffort };
export { isReasoningEffort, REASONING_EFFORTS };
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "high";
export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "Extra high",
	max: "Max"
};

export type ChatModelDefinition = CatalogChatModel;

export interface ChatModelAccess {
	hasGeminiAccess: boolean;
	hasOpenRouterAccess: boolean;
	isPremiumEndpointPreferred?: boolean;
}

// The model catalog comes from the backend (see ModelCatalog.service.ts), so all of these are replaced when a newer one
// is applied. Importers always see the current values; don't copy them into module-level constants.
export let GEMINI_CHAT_MODELS: ChatModelDefinition[] = [];
export let OPENROUTER_CHAT_MODELS: ChatModelDefinition[] = [];
export let CHAT_MODELS: ChatModelDefinition[] = [];
export let DEFAULT_GEMINI_CHAT_MODEL = "";
export let DEFAULT_OPENROUTER_CHAT_MODEL = "";
export let DEFAULT_OPENROUTER_NARRATOR_MODEL = "";
export let DEFAULT_OPENROUTER_TITLE_MODEL = "";
/** A small model for side jobs on the user's own Gemini key: naming a chat, checking that the key works. */
export let DEFAULT_GEMINI_UTILITY_MODEL = "";
let chatModelMap = new Map<string, ChatModelDefinition>();

export function applyChatCatalog({ models, defaults }: ModelCatalog["chat"]): void {
	GEMINI_CHAT_MODELS = models.filter((model) => model.provider === "gemini");
	OPENROUTER_CHAT_MODELS = models.filter((model) => model.provider === "openrouter");
	CHAT_MODELS = [...GEMINI_CHAT_MODELS, ...OPENROUTER_CHAT_MODELS];
	chatModelMap = new Map(CHAT_MODELS.map((model) => [model.id, model]));
	DEFAULT_GEMINI_CHAT_MODEL = defaults.gemini;
	DEFAULT_OPENROUTER_CHAT_MODEL = defaults.openRouter;
	DEFAULT_OPENROUTER_NARRATOR_MODEL = defaults.openRouter;
	DEFAULT_OPENROUTER_TITLE_MODEL = defaults.openRouterUtility;
	DEFAULT_GEMINI_UTILITY_MODEL = defaults.geminiUtility;
}

applyChatCatalog(BUNDLED_MODEL_CATALOG.chat);

export function requiresThoughtSignaturesInHistory(_model: string): boolean {
	return false;
}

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

// The closest level the model accepts; undefined when it takes no levels.
export function resolveReasoningEffort(
	model: string | null | undefined,
	requested: ReasoningEffort
): ReasoningEffort | undefined {
	return nearestReasoningEffort(getChatModelDefinition(model)?.reasoningEfforts, requested);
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
		if (isChatModelDeprecated(model)) {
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
	return getAccessibleChatModels(access).filter((model) => model.roleplaySuggestions);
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
	return definition?.localOnly ? definition.premiumModel : model;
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
		return DEFAULT_GEMINI_CHAT_MODEL;
	}

	if ((args.openRouterApiKey || "").trim()) {
		return DEFAULT_OPENROUTER_NARRATOR_MODEL;
	}

	return DEFAULT_GEMINI_CHAT_MODEL;
}
