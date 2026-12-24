import { BUNDLED_MODEL_CATALOG } from "../backend-contract/bundled-model-catalog";
import type {
	CatalogAttachmentRule,
	CatalogChatModel,
	CatalogImageModel,
	CatalogLoraBaseModel,
	ModelCatalog
} from "../backend-contract/model-catalog";
import { isReasoningEffort } from "../backend-contract/reasoning-effort";
import { ImageModelProvider } from "../types/ImageModels";
import { isDeprecated } from "./deprecation";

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

function positive(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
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
		roleplaySuggestionThinkingCap: positive(raw.roleplaySuggestionThinkingCap),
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

function parseMessageLimits(raw: unknown): ModelCatalog["messages"] | null {
	if (!isObject(raw) || !isObject(raw.characterLimits)) return null;

	const { pro, pro_plus, max } = raw.characterLimits;
	return { characterLimits: { pro: positive(pro), pro_plus: positive(pro_plus), max: positive(max) } };
}

function parseAttachmentRule(raw: unknown): CatalogAttachmentRule | null {
	if (!isObject(raw)) return null;

	const label = text(raw.label);
	const extensions = list(raw.extensions, (item): item is string => typeof item === "string" && item.startsWith("."));
	const mimeTypes = list(raw.mimeTypes, (item) => typeof item === "string");
	const maxBytes = positive(raw.maxBytes);
	return label && extensions && mimeTypes && maxBytes ? { label, extensions, mimeTypes, maxBytes } : null;
}

function parseAttachmentLimits(raw: unknown): ModelCatalog["attachments"] | null {
	if (!isObject(raw) || !Array.isArray(raw.rules)) return null;

	const maxFiles = positive(raw.maxFiles);
	const maxBytes = positive(raw.maxBytes);
	const rules = raw.rules.map(parseAttachmentRule).filter((rule) => rule !== null);
	return maxFiles && maxBytes && rules.length > 0 ? { maxFiles, maxBytes, rules } : null;
}

/** Null for an entry this version of the app can't use, e.g. a model that runs nowhere it knows. */
function parseImageModel(raw: unknown): CatalogImageModel | null {
	if (!isObject(raw)) return null;

	const id = text(raw.id);
	const label = text(raw.label);
	const promptType = raw.promptType;
	const providers = list(raw.providers, (item): item is ImageModelProvider =>
		Object.values<unknown>(ImageModelProvider).includes(item)
	);
	if (!id || !label || !providers || (promptType !== "TAG" && promptType !== "SEMANTIC")) return null;

	return {
		id,
		label,
		providers,
		generation: flag(raw.generation) ?? false,
		editing: flag(raw.editing) ?? false,
		promptType,
		loraArchitecture: text(raw.loraArchitecture),
		maxInputImages: positive(raw.maxInputImages),
		openRouterModelId: text(raw.openRouterModelId),
		deprecationDate: text(raw.deprecationDate),
		replacementModel: text(raw.replacementModel)
	};
}

function parseImages(raw: unknown): ModelCatalog["images"] | null {
	if (!isObject(raw) || !Array.isArray(raw.models)) return null;

	const models = raw.models.map(parseImageModel).filter((model) => model !== null);
	const rawDefaults = isObject(raw.defaults) ? raw.defaults : {};
	const defaultModel = (capability: "generation" | "editing"): string | undefined => {
		const candidates = models.filter((model) => model[capability] && !isDeprecated(model));
		return (candidates.find((model) => model.id === rawDefaults[capability]) ?? candidates[0])?.id;
	};
	const generation = defaultModel("generation");
	const editing = defaultModel("editing");
	return generation && editing ? { models, defaults: { generation, editing } } : null;
}

function parseLoras(raw: unknown): ModelCatalog["loras"] | null {
	if (!isObject(raw) || !Array.isArray(raw.baseModels)) return null;

	const baseModels = raw.baseModels
		.map((entry): CatalogLoraBaseModel | null => {
			const name = isObject(entry) && text(entry.name);
			const architecture = isObject(entry) && text(entry.architecture);
			return name && architecture ? { name, architecture } : null;
		})
		.filter((baseModel) => baseModel !== null);
	return { baseModels };
}

/**
 * Reads a catalog from the backend or from the cache, which a newer or older version of either may have written: fields
 * this version doesn't know are ignored, entries it can't use are skipped, and a part that is missing or unusable is taken
 * from the bundled catalog. Null when no usable chat model is left.
 */
export function parseModelCatalog(raw: unknown): ModelCatalog | null {
	if (!isObject(raw)) return null;

	const chat = parseChat(raw.chat);
	if (!chat) return null;
	return {
		chat,
		messages: parseMessageLimits(raw.messages) ?? BUNDLED_MODEL_CATALOG.messages,
		attachments: parseAttachmentLimits(raw.attachments) ?? BUNDLED_MODEL_CATALOG.attachments,
		images: parseImages(raw.images) ?? BUNDLED_MODEL_CATALOG.images,
		loras: parseLoras(raw.loras) ?? BUNDLED_MODEL_CATALOG.loras
	};
}
