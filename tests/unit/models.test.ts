import { afterEach, describe, expect, it, vi } from "vitest";

import {
	CHAT_MODELS,
	ImageModelId,
	ImageModelProvider,
	ImagePromptType,
	formatOriginModelLabel,
	getAccessibleChatModels,
	getAccessibleRoleplaySuggestionModels,
	getChatModelDefinition,
	getValidChatModel,
	getValidRoleplaySuggestionModel,
	resolveReasoningEffort,
	type ChatModelAccess
} from "../../src/types/Models";
import { DEFAULT_IMAGE_EDIT_MODEL, DEFAULT_IMAGE_MODEL, IMAGE_MODELS } from "../../src/constants/ImageModels";

function setNow(isoDateTime: string): void {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(isoDateTime));
}

afterEach(() => {
	vi.useRealTimers();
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

describe("OpenRouter free models", () => {
	// Derived from the flag so the tests follow the catalog instead of naming models.
	const FREE_MODEL_IDS = CHAT_MODELS.filter((model) => model.free).map((model) => model.id);
	const ownOpenRouterKeyAccess: ChatModelAccess = { hasGeminiAccess: false, hasOpenRouterAccess: true };
	const premiumAccess: ChatModelAccess = {
		hasGeminiAccess: true,
		hasOpenRouterAccess: true,
		isPremiumEndpointPreferred: true
	};

	it("offers OpenRouter's free models to someone on their own OpenRouter key", () => {
		expect(FREE_MODEL_IDS.length).toBeGreaterThan(0);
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
});
