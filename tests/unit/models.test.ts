import { afterEach, describe, expect, it, vi } from "vitest";

import {
	CHAT_MODELS,
	DEFAULT_OPENROUTER_TITLE_MODEL,
	ImageModelId,
	ImageModelProvider,
	ImagePromptType,
	OPENROUTER_CHAT_MODELS,
	formatOriginModelLabel,
	getAccessibleChatModels,
	getAccessibleRoleplaySuggestionModels,
	getChatModelDefinition,
	getValidChatModel,
	getValidRoleplaySuggestionModel,
	modelRequiresThinking,
	REASONING_EFFORTS,
	resolveReasoningEffort,
	type ChatModelAccess
} from "../../src/types/Models";
import { DEFAULT_IMAGE_EDIT_MODEL, DEFAULT_IMAGE_MODEL, IMAGE_MODELS } from "../../src/constants/ImageModels";

// Which chat models are offered depends on the clock once a model has a deprecation date.
const BEFORE_ANY_DEPRECATION = "2026-10-01T00:00:00Z";

function setNow(isoDateTime: string): void {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(isoDateTime));
}

afterEach(() => {
	vi.useRealTimers();
});

describe("default model roles", () => {
	it("uses GLM 5 for local OpenRouter chat title generation", () => {
		expect(DEFAULT_OPENROUTER_TITLE_MODEL).toBe("z-ai/glm-5");
	});
});

describe("image model definitions", () => {
	it("represents current image generation and editing models once", () => {
		const modelIds = IMAGE_MODELS.map((model) => model.id);

		expect(new Set(modelIds).size).toBe(modelIds.length);
		expect(modelIds.sort()).toEqual(
			[
				ImageModelId.ILLUSTRIOUS,
				ImageModelId.BLXL,
				ImageModelId.QWEN,
				ImageModelId.SEEDREAM,
				ImageModelId.PRUNA,
				ImageModelId.SEEDREAM_5_0_PRO,
				ImageModelId.SEEDREAM_4_5,
				ImageModelId.QWEN_2_0_PRO,
				ImageModelId.QWEN_2_0,
				ImageModelId.GEMINI_2_5_FLASH_IMAGE,
				ImageModelId.GEMINI_3_PRO_IMAGE_PREVIEW,
				ImageModelId.GEMINI_3_1_FLASH_IMAGE_PREVIEW,
				ImageModelId.GROK_IMAGINE_IMAGE_QUALITY
			].sort()
		);
	});

	it("keeps image defaults pointed at valid model capabilities", () => {
		expect(IMAGE_MODELS.find((model) => model.id === DEFAULT_IMAGE_MODEL)?.generation).toBe(true);
		expect(IMAGE_MODELS.find((model) => model.id === DEFAULT_IMAGE_EDIT_MODEL)?.editing).toBe(true);
	});

	it("records provider routes for dedicated image models", () => {
		for (const model of IMAGE_MODELS.filter((candidate) => !candidate.openRouterModelId)) {
			expect(model.providers).toEqual([ImageModelProvider.EDGE]);
		}
		for (const modelId of [
			ImageModelId.GEMINI_2_5_FLASH_IMAGE,
			ImageModelId.GEMINI_3_PRO_IMAGE_PREVIEW,
			ImageModelId.GEMINI_3_1_FLASH_IMAGE_PREVIEW
		]) {
			expect(IMAGE_MODELS.find((model) => model.id === modelId)?.providers).toEqual([
				ImageModelProvider.EDGE,
				ImageModelProvider.OPENROUTER,
				ImageModelProvider.GOOGLE
			]);
		}
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.GROK_IMAGINE_IMAGE_QUALITY)?.providers).toEqual([
			ImageModelProvider.EDGE,
			ImageModelProvider.OPENROUTER
		]);
	});

	it("stores prompt type per image model", () => {
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.ILLUSTRIOUS)?.promptType).toBe(
			ImagePromptType.TAG
		);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.BLXL)?.promptType).toBe(ImagePromptType.TAG);

		for (const modelId of [
			ImageModelId.QWEN,
			ImageModelId.SEEDREAM,
			ImageModelId.PRUNA,
			ImageModelId.SEEDREAM_5_0_PRO,
			ImageModelId.SEEDREAM_4_5,
			ImageModelId.QWEN_2_0_PRO,
			ImageModelId.QWEN_2_0
		]) {
			expect(IMAGE_MODELS.find((model) => model.id === modelId)?.promptType).toBe(ImagePromptType.SEMANTIC);
		}
	});

	it("declares Runware LoRA support only for open-weight models", () => {
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.ILLUSTRIOUS)?.loraArchitecture).toBe(
			"illustrious"
		);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.BLXL)?.loraArchitecture).toBe("sdxl");

		for (const model of IMAGE_MODELS.filter(
			(candidate) => candidate.id !== ImageModelId.ILLUSTRIOUS && candidate.id !== ImageModelId.BLXL
		)) {
			expect(model.loraArchitecture).toBeUndefined();
		}
	});

	it("stores editing input image limits in image model metadata", () => {
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.QWEN)?.maxInputImages).toBe(3);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.SEEDREAM)?.maxInputImages).toBe(5);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.PRUNA)?.maxInputImages).toBe(5);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.SEEDREAM_5_0_PRO)?.maxInputImages).toBe(5);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.SEEDREAM_4_5)?.maxInputImages).toBe(5);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.QWEN_2_0_PRO)?.maxInputImages).toBe(3);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.QWEN_2_0)?.maxInputImages).toBe(3);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.GEMINI_2_5_FLASH_IMAGE)?.maxInputImages).toBe(5);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.GEMINI_3_PRO_IMAGE_PREVIEW)?.maxInputImages).toBe(
			5
		);
		expect(
			IMAGE_MODELS.find((model) => model.id === ImageModelId.GEMINI_3_1_FLASH_IMAGE_PREVIEW)?.maxInputImages
		).toBe(5);
		expect(IMAGE_MODELS.find((model) => model.id === ImageModelId.GROK_IMAGINE_IMAGE_QUALITY)?.maxInputImages).toBe(
			3
		);
	});
});

describe("image models are not chat models", () => {
	it("keeps dedicated image model IDs out of the chat catalog", () => {
		for (const model of [
			"gemini-2.5-flash-image",
			"gemini-3-pro-image-preview",
			"gemini-3.1-flash-image-preview",
			"google/gemini-2.5-flash-image",
			"google/gemini-3-pro-image-preview",
			"google/gemini-3.1-flash-image-preview",
			"x-ai/grok-imagine-image-quality"
		]) {
			expect(getChatModelDefinition(model)).toBeUndefined();
		}
	});
});

describe("roleplay suggestion models", () => {
	it("requires thinking for Gemini 3.5 Flash local and OpenRouter variants", () => {
		expect(modelRequiresThinking("gemini-3.5-flash")).toBe(true);
		expect(modelRequiresThinking("google/gemini-3.5-flash")).toBe(true);
	});

	it("includes exactly the vetted roleplay suggestion models", () => {
		setNow(BEFORE_ANY_DEPRECATION);
		const fullAccess: ChatModelAccess = { hasGeminiAccess: true, hasOpenRouterAccess: true };

		const expectedModels = [
			"Gemini 3.1 Flash Lite",
			"Gemini 3.1 Flash Lite via OpenRouter",
			"DeepSeek V4.1 Flash 1017",
			"DeepSeek V4.1 Flash 1214",
			"Qwen3.8 Flash Next",
			"GLM 5.4",
			"Claude Haiku 5.5"
		];
		const receivedModels = getAccessibleRoleplaySuggestionModels(fullAccess).map((model) => model.label);

		expect(receivedModels.sort()).toEqual(expectedModels.sort());
	});

	it("maps local-only Gemini suggestion models to OpenRouter variants for premium endpoint access", () => {
		const premiumAccess: ChatModelAccess = {
			hasGeminiAccess: true,
			hasOpenRouterAccess: true,
			isPremiumEndpointPreferred: true
		};

		expect(getValidRoleplaySuggestionModel("gemini-3.1-flash-lite", premiumAccess)).toBe(
			"google/gemini-3.1-flash-lite"
		);
	});
});

describe("thinking-required models", () => {
	it("requires thinking for exactly the OpenRouter models whose reasoning is mandatory", () => {
		const expectedModels = [
			"google/gemini-3.5-flash",
			"google/gemini-3.5-flash-lite",
			"google/gemini-3.6-flash",
			"google/gemini-3.7-flash",
			"google/gemini-3.8-flash",
			"google/gemini-3.1-pro-preview",
			"google/gemini-2.5-pro",
			"openai/gpt-5.4-pro",
			"openai/gpt-6-astra",
			"openai/gpt-6.1-sol",
			"openai/gpt-6.3-astra",
			"openai/gpt-oss-120b",
			"anthropic/claude-fable-5",
			"anthropic/claude-fable-5.1",
			"anthropic/claude-opus-5.5",
			"anthropic/claude-sonnet-5.5",
			"aion-labs/aion-3.5",
			"aion-labs/aion-3.5-mini",
			"experiential/glm-5.3-flash-uncensored",
			"z-ai/glm-5.3",
			"z-ai/glm-5.3-flash",
			"z-ai/glm-5.3-flashx",
			"z-ai/glm-5.3-prime",
			"qwen/qwen3.8-max-0902",
			"qwen/qwen3.8-max-prime",
			"x-ai/grok-4.5",
			"x-ai/grok-4.6",
			"x-ai/grok-4.7",
			"google/gemini-4-hydrogen",
			"google/gemini-4-neon",
			"google/gemini-4-carbon",
			"google/gemini-4-argon",
			"openai/gpt-6.1-terra-pro",
			"openai/gpt-6.2-sol",
			"openai/gpt-6.2-sol-pro",
			"openai/gpt-6.2-astra",
			"openai/gpt-6.2-astra-pro",
			"anthropic/claude-fable-5.2",
			"z-ai/glm-5.3-flashx-legal",
			"z-ai/glm-5.4",
			"z-ai/glm-5.3:free"
		];
		const receivedModels = OPENROUTER_CHAT_MODELS.filter((model) => model.requiresThinking).map(
			(model) => model.id
		);

		expect(receivedModels.sort()).toEqual(expectedModels.sort());
	});
});

describe("OpenRouter free models", () => {
	const FREE_MODEL_IDS = [
		"z-ai/glm-5.3:free",
		"nvidia/nemotron-3-ultra-550b-a55b:free",
		"google/gemma-4-31b-it:free",
		"openrouter/free"
	];
	const ownOpenRouterKeyAccess: ChatModelAccess = { hasGeminiAccess: false, hasOpenRouterAccess: true };
	const premiumAccess: ChatModelAccess = {
		hasGeminiAccess: true,
		hasOpenRouterAccess: true,
		isPremiumEndpointPreferred: true
	};

	it("offers exactly OpenRouter's free models to someone on their own OpenRouter key", () => {
		const offeredFreeModels = getAccessibleChatModels(ownOpenRouterKeyAccess)
			.filter((model) => model.free)
			.map((model) => model.id);

		expect(offeredFreeModels.sort()).toEqual([...FREE_MODEL_IDS].sort());
	});

	it("never offers a free model while the premium endpoint is preferred", () => {
		const offeredFreeModels = getAccessibleChatModels(premiumAccess).filter((model) => model.free);

		expect(offeredFreeModels).toEqual([]);
	});

	it("moves a saved free model to a premium endpoint model instead of sending it to the backend", () => {
		for (const freeModelId of FREE_MODEL_IDS) {
			const premiumModel = getValidChatModel(freeModelId, premiumAccess);

			expect(getChatModelDefinition(premiumModel)?.free, `${freeModelId} reached the premium endpoint`).not.toBe(
				true
			);
			expect(getChatModelDefinition(premiumModel)?.localOnly).not.toBe(true);
		}
	});

	it("keeps a saved free model selected on an own OpenRouter key", () => {
		expect(getValidChatModel("z-ai/glm-5.3:free", ownOpenRouterKeyAccess)).toBe("z-ai/glm-5.3:free");
	});
});

describe("premium-only OpenRouter models", () => {
	// Derived from the flag so the tests follow the model list instead of naming models.
	const PREMIUM_ONLY_IDS = CHAT_MODELS.filter((model) => model.premiumOnly).map((model) => model.id);
	const ownKeyAccess: ChatModelAccess = { hasGeminiAccess: false, hasOpenRouterAccess: true };
	const ownKeyWithGeminiAccess: ChatModelAccess = {
		hasGeminiAccess: true,
		hasOpenRouterAccess: true,
		isPremiumEndpointPreferred: false
	};
	const premiumAccess: ChatModelAccess = {
		hasGeminiAccess: true,
		hasOpenRouterAccess: true,
		isPremiumEndpointPreferred: true
	};

	it("has premium-only models to check", () => {
		expect(PREMIUM_ONLY_IDS.length).toBeGreaterThan(0);
	});

	// Experiential Labs models are only served by zozo-edge, so an own OpenRouter key can't run them.
	it("marks every Experiential Labs model as premium-only", () => {
		const experientialIds = CHAT_MODELS.filter((model) => model.id.startsWith("experiential/")).map(
			(model) => model.id
		);

		expect(experientialIds.length).toBeGreaterThan(0);
		expect(PREMIUM_ONLY_IDS).toEqual(expect.arrayContaining(experientialIds));
	});

	it("hides premium-only models unless the premium endpoint is preferred", () => {
		const ownKeyModelIds = getAccessibleChatModels(ownKeyAccess).map((model) => model.id);
		const ownKeyWithGeminiModelIds = getAccessibleChatModels(ownKeyWithGeminiAccess).map((model) => model.id);

		for (const modelId of PREMIUM_ONLY_IDS) {
			expect(ownKeyModelIds).not.toContain(modelId);
			expect(ownKeyWithGeminiModelIds).not.toContain(modelId);
		}
	});

	it("offers premium-only models while the premium endpoint is preferred", () => {
		const offeredModelIds = getAccessibleChatModels(premiumAccess).map((model) => model.id);

		for (const modelId of PREMIUM_ONLY_IDS) {
			expect(offeredModelIds).toContain(modelId);
		}
	});

	it("replaces a saved premium-only model on an own OpenRouter key", () => {
		const replacement = getValidChatModel(PREMIUM_ONLY_IDS[0], ownKeyAccess);
		const offeredModelIds = getAccessibleChatModels(ownKeyAccess).map((model) => model.id);

		expect(PREMIUM_ONLY_IDS).not.toContain(replacement);
		expect(offeredModelIds).toContain(replacement);
	});
});

describe("chat model deprecation", () => {
	const fullAccess: ChatModelAccess = { hasGeminiAccess: true, hasOpenRouterAccess: true };
	const premiumAccess: ChatModelAccess = {
		hasGeminiAccess: true,
		hasOpenRouterAccess: true,
		isPremiumEndpointPreferred: true
	};

	it("stores the backend's deprecation dates, shared by the Gemini-key variants of those models", () => {
		const datedModels = Object.fromEntries(
			CHAT_MODELS.filter((model) => model.deprecationDate).map((model) => [model.id, model.deprecationDate])
		);

		expect(datedModels).toEqual({
			"gemini-2.5-flash": "2026-10-20T00:00:00Z",
			"gemini-2.5-flash-lite": "2026-10-20T00:00:00Z",
			"gemini-2.5-pro": "2026-10-20T00:00:00Z",
			"google/gemini-2.5-flash": "2026-10-20T00:00:00Z",
			"google/gemini-2.5-flash-lite": "2026-10-20T00:00:00Z",
			"google/gemini-2.5-pro": "2026-10-20T00:00:00Z",
			"google/gemini-3.6-flash": "2027-01-28T00:00:00Z",
			"google/gemini-3.7-flash": "2027-01-28T00:00:00Z",
			"inception/mercury-2": "2026-11-08T00:00:00Z",
			"inception/mercury-2.5": "2026-11-08T00:00:00Z",
			"openai/gpt-5.3-chat": "2026-10-08T00:00:00Z",
			"qwen/qwen3.6-max-preview": "2026-10-09T00:00:00Z"
		});
	});

	it("gives every deprecation date an explicit timezone", () => {
		for (const model of CHAT_MODELS.filter((candidate) => candidate.deprecationDate)) {
			expect(model.deprecationDate, model.id).toMatch(
				/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
			);
			expect(Number.isFinite(Date.parse(model.deprecationDate!)), model.id).toBe(true);
		}
	});

	it("offers a model and its Gemini-key variant until the deprecation moment and not from then on", () => {
		setNow("2026-10-19T23:59:59.999Z");
		const offeredBefore = getAccessibleChatModels(fullAccess).map((model) => model.id);
		expect(offeredBefore).toContain("google/gemini-2.5-flash");
		expect(offeredBefore).toContain("gemini-2.5-flash");

		setNow("2026-10-20T00:00:00.000Z");
		const offeredFromThenOn = getAccessibleChatModels(fullAccess).map((model) => model.id);
		expect(offeredFromThenOn).not.toContain("google/gemini-2.5-flash");
		expect(offeredFromThenOn).not.toContain("gemini-2.5-flash");
	});

	it("never offers a Mega model for roleplay suggestions", () => {
		expect(getAccessibleRoleplaySuggestionModels(fullAccess).filter((model) => model.mega)).toEqual([]);
	});

	it("replaces a saved model with the first offered one once it is deprecated", () => {
		setNow("2026-10-08T23:59:59Z");
		expect(getValidChatModel("qwen/qwen3.6-max-preview", premiumAccess)).toBe("qwen/qwen3.6-max-preview");

		setNow("2026-10-09T00:00:00Z");
		const replacement = getValidChatModel("qwen/qwen3.6-max-preview", premiumAccess);

		expect(replacement).not.toBe("qwen/qwen3.6-max-preview");
		expect(replacement).toBe(getAccessibleChatModels(premiumAccess)[0].id);
	});

	it("replaces a saved Gemini 2.5 Pro with Gemini 3 Flash Preview once it is deprecated", () => {
		setNow("2026-10-19T23:59:59Z");
		expect(getValidChatModel("google/gemini-2.5-pro", premiumAccess)).toBe("google/gemini-2.5-pro");

		setNow("2026-10-20T00:00:00Z");
		// Premium endpoint, whether the saved id is the OpenRouter or the Gemini-key one.
		expect(getValidChatModel("google/gemini-2.5-pro", premiumAccess)).toBe("google/gemini-3-flash-preview");
		expect(getValidChatModel("gemini-2.5-pro", premiumAccess)).toBe("google/gemini-3-flash-preview");
		// Own keys: each variant is replaced within its own provider.
		expect(getValidChatModel("google/gemini-2.5-pro", fullAccess)).toBe("google/gemini-3-flash-preview");
		expect(getValidChatModel("gemini-2.5-pro", fullAccess)).toBe("gemini-3-flash-preview");
	});

	it("falls back to the first offered model when the named replacement is not offered either", () => {
		setNow("2026-10-20T00:00:00Z");
		const openRouterOnly: ChatModelAccess = { hasGeminiAccess: false, hasOpenRouterAccess: true };

		expect(getValidChatModel("gemini-2.5-pro", openRouterOnly)).toBe(getAccessibleChatModels(openRouterOnly)[0].id);
	});

	it("names only replacements that exist, share the provider and are not retiring themselves", () => {
		for (const model of CHAT_MODELS.filter((candidate) => candidate.replacementModel)) {
			const replacement = getChatModelDefinition(model.replacementModel);

			expect(replacement, model.id).toBeDefined();
			expect(replacement?.provider, model.id).toBe(model.provider);
			expect(replacement?.deprecationDate, model.id).toBeUndefined();
		}
	});

	it("replaces a saved roleplay suggestion model with an offered one once it is deprecated", () => {
		setNow("2026-10-09T00:00:00Z");
		const replacement = getValidRoleplaySuggestionModel("qwen/qwen3.6-max-preview", premiumAccess);

		expect(replacement).not.toBe("qwen/qwen3.6-max-preview");
		expect(getAccessibleRoleplaySuggestionModels(premiumAccess).map((model) => model.id)).toContain(replacement);
	});

	it("keeps labelling messages written by a deprecated model", () => {
		setNow("2027-01-01T00:00:00Z");

		expect(formatOriginModelLabel("openai/gpt-5.3-chat")).toBe("GPT-5.3 Chat");
	});
});

describe("reasoning effort levels", () => {
	it("keeps a requested level the model supports", () => {
		expect(resolveReasoningEffort("anthropic/claude-opus-4.8", "max")).toBe("max");
		expect(resolveReasoningEffort("openai/gpt-5.4", "low")).toBe("low");
	});

	it("moves an unsupported level to the model's nearest one", () => {
		expect(resolveReasoningEffort("openai/gpt-5.4", "max")).toBe("xhigh");
		expect(resolveReasoningEffort("deepseek/deepseek-v4-pro", "minimal")).toBe("high");
		expect(resolveReasoningEffort("z-ai/glm-5.3", "xhigh")).toBe("max");
	});

	it("breaks a tie between two equally near levels toward the higher one", () => {
		// z-ai/glm-5.3 takes low, high and max; medium sits one step from both low and high
		expect(resolveReasoningEffort("z-ai/glm-5.3", "medium")).toBe("high");
	});

	it("resolves nothing for models that only turn thinking on or off", () => {
		expect(resolveReasoningEffort("z-ai/glm-5", "high")).toBeUndefined();
		expect(resolveReasoningEffort("unknown/model", "high")).toBeUndefined();
	});

	it("lists every model's levels in ascending order without duplicates", () => {
		for (const model of CHAT_MODELS) {
			const efforts = model.reasoningEfforts ?? [];
			const ranks = efforts.map((effort) => REASONING_EFFORTS.indexOf(effort));
			expect(ranks, model.id).toEqual([...new Set(ranks)].sort((a, b) => a - b));
		}
	});

	it("only gives levels to models that support thinking", () => {
		const leveledWithoutThinking = CHAT_MODELS.filter((model) => model.reasoningEfforts && !model.supportsThinking);
		expect(leveledWithoutThinking.map((model) => model.id)).toEqual([]);
	});
});
