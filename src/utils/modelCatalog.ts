import { BUNDLED_MODEL_CATALOG } from "../backend-contract/bundled-model-catalog";
import type { CatalogChatModel, ModelCatalog } from "../backend-contract/model-catalog";
import { isReasoningEffort } from "../backend-contract/reasoning-effort";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function flag(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function count(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function list<T>(value: unknown, isItem: (item: unknown) => item is T): T[] | undefined {
	const items = Array.isArray(value) ? value.filter(isItem) : [];
	return items.length > 0 ? items : undefined;
}

/** Null for an entry this version of the app can't use, e.g. a model from a provider it doesn't know. */
function parseChatModel(raw: unknown): CatalogChatModel | null {
	if (!isObject(raw)) return null;

	const id = text(raw.id);
	const label = text(raw.label);
	const provider = raw.provider;
	const supportsThinking = flag(raw.supportsThinking);
	if (!id || !label || (provider !== "gemini" && provider !== "openrouter") || supportsThinking === undefined) {
		return null;
	}

	return {
		id,
		label,
		premiumLabel: text(raw.premiumLabel),
		provider,
		localOnly: flag(raw.localOnly),
		premiumOnly: flag(raw.premiumOnly),
		free: flag(raw.free),
		premiumModel: text(raw.premiumModel),
		mega: flag(raw.mega),
		modelPickerGroup: text(raw.modelPickerGroup),
		supportsThinking,
		requiresThinking: flag(raw.requiresThinking),
		reasoningEfforts: list(raw.reasoningEfforts, isReasoningEffort),
		supportsTemperature: flag(raw.supportsTemperature) ?? true,
		supportsImageInput: flag(raw.supportsImageInput) ?? false,
		supportsFileInput: flag(raw.supportsFileInput) ?? false,
		supportsImageOutput: flag(raw.supportsImageOutput) ?? false,
		outputModalities: list(raw.outputModalities, (item) => item === "text" || item === "image"),
		consumesImageCredits: flag(raw.consumesImageCredits),
		roleplaySuggestions: flag(raw.roleplaySuggestions),
		roleplaySuggestionThinkingCap: count(raw.roleplaySuggestionThinkingCap),
		deprecationDate: text(raw.deprecationDate),
		replacementModel: text(raw.replacementModel)
	};
}

function parseChat(raw: unknown): ModelCatalog["chat"] | null {
	if (!isObject(raw) || !Array.isArray(raw.models)) return null;

	const models = raw.models.map(parseChatModel).filter((model) => model !== null);
	if (models.length === 0) return null;

	const rawDefaults = isObject(raw.defaults) ? raw.defaults : {};
	const bundledDefaults = BUNDLED_MODEL_CATALOG.chat.defaults;
	// A default has to be listed, or the app would select a model it knows nothing about.
	const defaultModel = (key: keyof typeof bundledDefaults, provider: CatalogChatModel["provider"]): string => {
		const candidates = models.filter((model) => model.provider === provider);
		return (
			[rawDefaults[key], bundledDefaults[key]].find(
				(id): id is string => typeof id === "string" && candidates.some((model) => model.id === id)
			) ??
			candidates[0]?.id ??
			bundledDefaults[key]
		);
	};

	return {
		models,
		defaults: {
			gemini: defaultModel("gemini", "gemini"),
			openRouter: defaultModel("openRouter", "openrouter"),
			geminiUtility: defaultModel("geminiUtility", "gemini"),
			openRouterUtility: defaultModel("openRouterUtility", "openrouter")
		}
	};
}

/**
 * Reads a catalog from the backend or from the cache, which a newer or older version of either may have written: fields
 * this version doesn't know are ignored and entries it can't use are skipped. Null when no usable catalog is left.
 */
export function parseModelCatalog(raw: unknown): ModelCatalog | null {
	if (!isObject(raw)) return null;

	const chat = parseChat(raw.chat);
	return chat && { chat };
}
