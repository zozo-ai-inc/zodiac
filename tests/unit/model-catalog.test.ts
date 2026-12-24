import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	BUNDLED_MODEL_CATALOG,
	BUNDLED_MODEL_CATALOG_SYNCED_AT
} from "../../src/backend-contract/bundled-model-catalog";
import type { ModelCatalog } from "../../src/backend-contract/model-catalog";
import type * as ModelsModule from "../../src/types/Models";
import { parseModelCatalog } from "../../src/utils/modelCatalog";
import savedPicks from "../fixtures/model-picks/v1.8.19.json";

type JsonCatalog = Record<string, any>;

const NEW_MODEL = {
	id: "example/next-model",
	label: "Next Model",
	provider: "openrouter",
	mega: false,
	supportsThinking: true,
	reasoningEfforts: ["low", "high"],
	supportsTemperature: true,
	supportsImageInput: true,
	supportsFileInput: false,
	supportsImageOutput: false
};
const ownKeys: ModelsModule.ChatModelAccess = { hasGeminiAccess: true, hasOpenRouterAccess: true };

/** The bundled catalog as the backend would send it, changed by the test. */
function catalogResponse(change: (catalog: JsonCatalog) => void = () => {}): JsonCatalog {
	const catalog = JSON.parse(JSON.stringify(BUNDLED_MODEL_CATALOG)) as JsonCatalog;
	change(catalog);
	return catalog;
}

const withNewModel = () => catalogResponse((catalog) => catalog.chat.models.push(NEW_MODEL));

function saveToCache(catalog: unknown, savedAt: number): void {
	localStorage.setItem("modelCatalog", JSON.stringify({ savedAt: new Date(savedAt).toISOString(), catalog }));
}

const bundledAt = Date.parse(BUNDLED_MODEL_CATALOG_SYNCED_AT);

/** The catalog is module state, so every test starts the app's modules afresh. */
async function startApp() {
	vi.resetModules();
	const service = await import("../../src/services/ModelCatalog.service");
	const models = await import("../../src/types/Models");
	service.applyCachedModelCatalog();
	return { service, models };
}

function respondWith(body: unknown, status = 200): void {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }))
	);
}

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.doMock("../../src/services/SupabaseClient", () => ({ SUPABASE_URL: "https://project.supabase.test" }));
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("reading a catalog", () => {
	it("keeps everything in the bundled catalog", () => {
		expect(JSON.parse(JSON.stringify(parseModelCatalog(catalogResponse())))).toEqual(catalogResponse());
	});

	it("ignores fields it does not know", () => {
		const catalog = parseModelCatalog(
			catalogResponse((raw) => {
				raw.future = { anything: true };
				raw.chat.models[0].contextWindow = 1_000_000;
			})
		);

		expect(catalog?.chat.models[0]).not.toHaveProperty("contextWindow");
		expect(catalog?.chat.models).toHaveLength(BUNDLED_MODEL_CATALOG.chat.models.length);
	});

	it("skips models it cannot use and keeps the others", () => {
		const catalog = parseModelCatalog(
			catalogResponse((raw) => {
				raw.chat.models = [
					{ ...NEW_MODEL, id: "example/unknown-provider", provider: "somewhere-else" },
					{ ...NEW_MODEL, id: "example/no-label", label: "" },
					null,
					NEW_MODEL
				];
			})
		);

		expect(catalog?.chat.models.map((model) => model.id)).toEqual([NEW_MODEL.id]);
	});

	it("drops thinking levels it does not know but keeps the model", () => {
		const catalog = parseModelCatalog(
			catalogResponse((raw) => raw.chat.models.push({ ...NEW_MODEL, reasoningEfforts: ["low", "extreme"] }))
		);

		expect(catalog?.chat.models.at(-1)?.reasoningEfforts).toEqual(["low"]);
	});

	it("replaces a default model that is not listed", () => {
		const catalog = parseModelCatalog(
			catalogResponse((raw) => {
				raw.chat.models = [NEW_MODEL];
				raw.chat.defaults.openRouter = "example/not-listed";
			})
		);

		expect(catalog?.chat.defaults.openRouter).toBe(NEW_MODEL.id);
	});

	it.each(["messages", "attachments", "images", "loras"])(
		"uses the bundled %s when that part is missing or unusable",
		(part) => {
			for (const value of [
				undefined,
				null,
				{},
				{ rules: [], characterLimits: "none", models: [], baseModels: "none" }
			]) {
				const catalog = parseModelCatalog(catalogResponse((raw) => (raw[part] = value)));

				expect(catalog?.[part as keyof ModelCatalog]).toEqual(
					BUNDLED_MODEL_CATALOG[part as keyof ModelCatalog]
				);
			}
		}
	);

	it("rejects a catalog without a usable model", () => {
		expect(parseModelCatalog(null)).toBeNull();
		expect(parseModelCatalog({})).toBeNull();
		expect(parseModelCatalog(catalogResponse((raw) => (raw.chat.models = [])))).toBeNull();
		expect(parseModelCatalog("<html>Bad gateway</html>")).toBeNull();
	});
});

describe("choosing a catalog", () => {
	it("starts on the bundled catalog the first time", async () => {
		const { models } = await startApp();

		expect(models.CHAT_MODELS).toHaveLength(BUNDLED_MODEL_CATALOG.chat.models.length);
	});

	it("starts on the last fetched catalog when the backend is out of reach", async () => {
		respondWith(withNewModel());
		await (await startApp()).service.refreshModelCatalog();

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Promise.reject(new TypeError("Failed to fetch")))
		);
		const { service, models } = await startApp();
		await service.refreshModelCatalog();

		expect(models.getChatModelDefinition(NEW_MODEL.id)?.label).toBe("Next Model");
	});

	it("prefers the bundled catalog over a cached one from before the app update", async () => {
		saveToCache(withNewModel(), bundledAt - 1);
		const { models } = await startApp();

		expect(models.isKnownChatModel(NEW_MODEL.id)).toBe(false);
	});

	it.each([
		["is not JSON", "{"],
		["has no catalog", JSON.stringify({ savedAt: new Date(bundledAt + 1).toISOString() })],
		["is null", "null"]
	])("starts on the bundled catalog when the cached one %s", async (_case, stored) => {
		localStorage.setItem("modelCatalog", stored);
		const { models } = await startApp();

		expect(models.CHAT_MODELS).toHaveLength(BUNDLED_MODEL_CATALOG.chat.models.length);
	});

	it.each([
		["an error", "Service unavailable", 503],
		["a page that is not JSON", "<html></html>", 200],
		["an unusable catalog", { chat: { models: [] } }, 200]
	])(
		"keeps the current catalog and its cached copy when the backend answers with %s",
		async (_case, body, status) => {
			saveToCache(withNewModel(), bundledAt + 1);
			const { service, models } = await startApp();
			const cachedBefore = localStorage.getItem("modelCatalog");
			respondWith(body, status);
			await service.refreshModelCatalog();

			expect(models.isKnownChatModel(NEW_MODEL.id)).toBe(true);
			expect(localStorage.getItem("modelCatalog")).toBe(cachedBefore);
		}
	);

	it("asks for the catalog without sending the user's sign-in", async () => {
		respondWith(catalogResponse());
		await (await startApp()).service.refreshModelCatalog();

		const [url, init] = vi.mocked(fetch).mock.calls[0];
		expect(url).toBe("https://project.supabase.test/functions/v1/get-model-catalog");
		expect(init?.headers).toBeUndefined();
	});
});

describe("applying a fetched catalog", () => {
	it("offers a new chat model and uses new default models", async () => {
		const { service, models } = await startApp();
		respondWith(
			catalogResponse((catalog) => {
				catalog.chat.models.push(NEW_MODEL);
				catalog.chat.defaults.openRouterUtility = NEW_MODEL.id;
			})
		);
		await service.refreshModelCatalog();

		expect(models.getAccessibleChatModels(ownKeys).map((model) => model.id)).toContain(NEW_MODEL.id);
		expect(models.resolveReasoningEffort(NEW_MODEL.id, "max")).toBe("high");
		expect(models.DEFAULT_OPENROUTER_TITLE_MODEL).toBe(NEW_MODEL.id);
	});

	it("moves a saved pick to the replacement of a retired model and keeps the old label", async () => {
		const { service, models } = await startApp();
		respondWith(
			catalogResponse((catalog) => {
				const model = catalog.chat.models.find(
					(candidate: { id: string }) => candidate.id === "openai/gpt-5.5"
				);
				model.deprecationDate = "2026-01-01T00:00:00Z";
				model.replacementModel = NEW_MODEL.id;
				catalog.chat.models.push(NEW_MODEL);
			})
		);
		await service.refreshModelCatalog();

		expect(models.getValidChatModel("openai/gpt-5.5", ownKeys)).toBe(NEW_MODEL.id);
		expect(models.formatOriginModelLabel("openai/gpt-5.5")).toContain("GPT-5.5");
	});
});

describe("applying fetched limits", () => {
	it("uses the message limits the backend enforces", async () => {
		const { service } = await startApp();
		const { getPremiumMessageCharacterLimit } = await import("../../src/utils/payloadLimits");
		respondWith(catalogResponse((catalog) => (catalog.messages.characterLimits = { pro: 8000 })));
		await service.refreshModelCatalog();

		expect(getPremiumMessageCharacterLimit("pro", true)).toBe(8000);
		expect(getPremiumMessageCharacterLimit("max", true)).toBeNull();
	});

	it("accepts the file types, sizes and counts the backend accepts", async () => {
		const { service } = await startApp();
		const attachments = await import("../../src/utils/attachments");
		const csv = new File(["a,b"], "table.csv", { type: "text/csv" });
		const longText = new File(["x".repeat(20)], "notes.txt", { type: "text/plain" });
		expect(attachments.validateAttachmentFile(csv).ok).toBe(false);
		expect(attachments.validateAttachmentFile(longText).ok).toBe(true);

		respondWith(
			catalogResponse((catalog) => {
				catalog.attachments = {
					maxFiles: 2,
					maxBytes: 100,
					rules: [
						{ label: "TXT", extensions: [".txt"], mimeTypes: ["text/plain"], maxBytes: 10 },
						{ label: "CSV", extensions: [".csv"], mimeTypes: ["text/csv"], maxBytes: 100 }
					]
				};
			})
		);
		await service.refreshModelCatalog();

		expect(attachments.validateAttachmentFile(csv).ok).toBe(true);
		expect(attachments.validateAttachmentFile(longText)).toMatchObject({ ok: false, reason: "too-large" });
		expect(attachments.getAttachmentValidationSummary([csv, csv, csv]).tooMany).toBe(true);
		expect(attachments.SUPPORTED_ACCEPT_ATTRIBUTE).toBe(".txt,.csv,text/plain,text/csv");
		expect(attachments.SUPPORTED_TYPES_LABEL).toBe("TXT and CSV files");
	});
});

describe("applying fetched image models and LoRAs", () => {
	const newImageModel = {
		id: "next-image",
		label: "Next Image",
		providers: ["EDGE", "SOMEWHERE_ELSE"],
		generation: true,
		editing: false,
		promptType: "TAG",
		loraArchitecture: "next"
	};

	it("offers a new image model with the LoRAs made for it", async () => {
		const { service } = await startApp();
		const images = await import("../../src/constants/ImageModels");
		const loras = await import("../../src/constants/Loras");
		respondWith(
			catalogResponse((catalog) => {
				catalog.images.models.push(newImageModel, {
					...newImageModel,
					id: "elsewhere",
					providers: ["ELSEWHERE"]
				});
				catalog.images.defaults.generation = newImageModel.id;
				catalog.loras.baseModels.push({ name: "Next 1.0", architecture: "next" });
			})
		);
		await service.refreshModelCatalog();

		expect(images.IMAGE_MODELS.at(-1)).toMatchObject({ id: "next-image", providers: ["EDGE"] });
		expect(images.DEFAULT_IMAGE_MODEL).toBe("next-image");
		expect(loras.loraArchitectureFromCivitaiBaseModel("next 1.0")).toBe("next");
		expect(loras.supportedLoraBaseModelLabels()).toContain("Next 1.0");
	});

	it("stops offering a retired image model but keeps its label and moves picks to its replacement", async () => {
		const { service, models } = await startApp();
		const images = await import("../../src/constants/ImageModels");
		respondWith(
			catalogResponse((catalog) => {
				const model = catalog.images.models.find(
					(candidate: { id: string }) => candidate.id === "seedream-4-5"
				);
				model.deprecationDate = "2026-01-01T00:00:00Z";
				model.replacementModel = "seedream-5-0-pro";
			})
		);
		await service.refreshModelCatalog();

		expect(images.getValidImageModel("seedream-4-5", "generation")).toBe("seedream-5-0-pro");
		expect(images.getValidImageModel("seedream-4-5", "editing")).toBe("seedream-5-0-pro");
		expect(models.formatOriginModelLabel("seedream-4-5")).toBe("Seedream 4.5");
	});
});

// A model that is gone from the catalog altogether would leave old messages with a bare id and picks without their
// replacement, so everything a released version offered has to stay listed.
describe("models saved by released versions", () => {
	const bundled: ModelCatalog = BUNDLED_MODEL_CATALOG;

	it("still labels every chat model v1.8.19 offered", () => {
		const listed = new Set(bundled.chat.models.map((model) => model.id));

		expect(savedPicks.chat.map((model) => model.id).filter((id) => !listed.has(id))).toEqual([]);
	});

	it("still labels every image model v1.8.19 offered", () => {
		const listed = new Set(bundled.images.models.map((model) => model.id));
		const saved = [...savedPicks.imageGeneration, ...savedPicks.imageEditing].map((model) => model.id);

		expect(saved.filter((id) => !listed.has(id))).toEqual([]);
	});

	it("still finds a usable model for every chat pick v1.8.19 could save", async () => {
		const { models } = await startApp();
		for (const access of [ownKeys, { ...ownKeys, isPremiumEndpointPreferred: true }]) {
			const offered = models.getAccessibleChatModels(access).map((model) => model.id);
			for (const { id } of savedPicks.chat) {
				expect(offered, id).toContain(models.getValidChatModel(id, access));
			}
		}
	});
});
