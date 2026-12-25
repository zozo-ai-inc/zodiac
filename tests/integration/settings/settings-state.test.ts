import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatModelDefinition } from "../../../src/types/Models";
import { DEFAULT_IMAGE_EDIT_MODEL, DEFAULT_IMAGE_MODEL } from "../../../src/constants/ImageModels";
import v1812Takeout from "../../fixtures/takeout/v1.8.12-local-with-thinking-budget.json";
import v1814Takeout from "../../fixtures/takeout/v1.8.14-local-chats-personas-settings.json";
import { bootstrapAppDom } from "../../helpers/dom";
import { trackGlobalListeners } from "../../helpers/listeners";

// Only the account and the cloud push are mocked. The settings service, its controls and index.html are real.
vi.mock("../../../src/services/Supabase.service", () => ({
	SUPABASE_URL: "https://example.supabase.co",
	getSubscriptionTier: (subscription: { tier?: string } | null) => subscription?.tier ?? "free",
	getUserSubscription: async () => null,
	getAuthHeaders: async () => ({}),
	isImageGenerationAvailable: async () => ({ enabled: true, type: "all" })
}));

const queueSettingsPush = vi.hoisted(() => vi.fn());
vi.mock("../../../src/services/CloudSettings.service", () => ({ SETTINGS_PUSH_DEBOUNCE_MS: 2000, queueSettingsPush }));

vi.mock("../../../src/services/Chats.service", () => ({ getCurrentChat: async () => null }));
vi.mock("../../../src/services/Message.service", () => ({ send: async () => undefined }));
vi.mock("../../../src/services/Personality.service", () => ({
	onPersonasChange: () => undefined,
	getSelected: async () => null
}));

const CONTROLS = import.meta.glob(
	"../../../src/components/static/{ApiKeyInput,DelimiterSettings,DisplaySettings,ImageEditModelSelector,ImageModelSelector,ModelSelector,ReasoningEffortSelect,RoleplayComposer,SettingsToggles,SteppedSlider,TemperatureSlider,ThinkingSelector,maxOutputTokens}.component.ts"
);

const GPT = "openai/gpt-5.4";
const CLAUDE = "anthropic/claude-opus-4.8";
const DEBOUNCED_PUSH = { label: "settings", debounceMs: 2000 };

// Every setting the panel saves, each at a value other than its default.
const SAVED_SETTINGS = {
	API_KEY: "saved-gemini-key",
	OPENROUTER_API_KEY: "saved-openrouter-key",
	maxTokens: "2048",
	TEMPERATURE: "120",
	model: GPT,
	imageModel: "qwen-2-0",
	imageEditModel: "seedream-4-5",
	roleplaySuggestionModel: "z-ai/glm-5.4",
	autoscroll: "false",
	streamResponses: "false",
	rpgGroupChatsProgressAutomatically: "true",
	allowPersonaPinging: "false",
	dynamicGroupChatPingOnly: "true",
	fullWidthChat: "true",
	enableThinking: "false",
	uiScale: "1.25",
	delimiterPreset: "custom",
	customDialogueInstruction: "Use curly quotes.",
	customActionInstruction: "Use brackets.",
	customThoughtInstruction: "Use asterisks."
};

function save(settings: Record<string, string>): void {
	for (const [key, value] of Object.entries(settings)) localStorage.setItem(key, value);
}

function savedSettings(): Record<string, string | null> {
	return Object.fromEntries(Object.keys(SAVED_SETTINGS).map((key) => [key, localStorage.getItem(key)]));
}

function control<T extends HTMLInputElement | HTMLSelectElement>(id: string): T {
	const element = document.querySelector<T>(`#${id}`);
	if (!element) throw new Error(`Missing settings control #${id}`);
	return element;
}

/** Changes a control the way a user does: a new value, then the input and change events. */
function edit(id: string, value: string | boolean): void {
	const element = control<HTMLInputElement>(id);
	if (typeof value === "boolean") element.checked = value;
	else element.value = value;
	element.dispatchEvent(new Event("input", { bubbles: true }));
	element.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Loads the controls and the settings service in the order the app starts them. */
async function startApp() {
	const settingsService = await import("../../../src/services/Settings.service");
	for (const load of Object.values(CONTROLS)) await load();
	settingsService.initialize();
	return settingsService;
}

function signIn(tier: string): void {
	window.dispatchEvent(new CustomEvent("auth-state-changed", { detail: { loggedIn: true, subscription: { tier } } }));
}

describe("settings state", () => {
	let removeListeners: () => void;

	beforeEach(() => {
		vi.resetModules();
		queueSettingsPush.mockClear();
		// Pinned so the offered models do not change as their retirement dates pass.
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
		document.documentElement.removeAttribute("style");
		document.body.removeAttribute("class");
		bootstrapAppDom();
		removeListeners = trackGlobalListeners();
	});

	afterEach(() => {
		removeListeners();
		vi.useRealTimers();
	});

	describe("loading saved settings", () => {
		const KEYS = { API_KEY: "saved-gemini-key", OPENROUTER_API_KEY: "saved-openrouter-key" };
		const DEFAULTS = {
			maxTokens: "1000",
			temperature: "60",
			model: "gemini-3.1-flash-lite",
			imageModel: DEFAULT_IMAGE_MODEL as string,
			imageEditModel: DEFAULT_IMAGE_EDIT_MODEL as string,
			roleplaySuggestionModel: "gemini-3.1-flash-lite",
			autoscroll: true,
			streamResponses: true,
			rpgGroupChatsProgressAutomatically: false,
			allowPersonaPinging: true,
			dynamicGroupChatPingOnly: false,
			fullWidthChat: false,
			enableThinking: true,
			uiScale: 1,
			reasoningEffort: "high",
			delimiterPreset: "zodiac",
			customDelimiterInstructions: { dialogue: "", action: "", thought: "" }
		};

		it.each<{ name: string; saved: Record<string, string>; expected: typeof DEFAULTS }>([
			{ name: "nothing saved", saved: {}, expected: DEFAULTS },
			{
				name: "a v1.8.12 export with the removed thinking budget",
				saved: v1812Takeout.payload.settings,
				expected: DEFAULTS
			},
			{
				name: "a v1.8.14 export",
				saved: v1814Takeout.payload.settings,
				expected: { ...DEFAULTS, delimiterPreset: "novel" }
			},
			{
				name: "every setting changed from its default",
				saved: { ...SAVED_SETTINGS, reasoningEffort: "low" },
				expected: {
					maxTokens: "2048",
					temperature: "120",
					model: GPT,
					imageModel: "qwen-2-0",
					imageEditModel: "seedream-4-5",
					roleplaySuggestionModel: "z-ai/glm-5.4",
					autoscroll: false,
					streamResponses: false,
					rpgGroupChatsProgressAutomatically: true,
					allowPersonaPinging: false,
					dynamicGroupChatPingOnly: true,
					fullWidthChat: true,
					enableThinking: false,
					uiScale: 1.25,
					reasoningEffort: "low",
					delimiterPreset: "custom",
					customDelimiterInstructions: {
						dialogue: "Use curly quotes.",
						action: "Use brackets.",
						thought: "Use asterisks."
					}
				}
			},
			{
				name: "values the app no longer accepts",
				saved: {
					TEMPERATURE: "999",
					model: "removed/chat-model",
					imageModel: "removed-image-model",
					imageEditModel: "removed-editing-model",
					roleplaySuggestionModel: "removed/suggestion-model",
					uiScale: "3",
					reasoningEffort: "ultra",
					delimiterPreset: "removed-preset"
				},
				expected: { ...DEFAULTS, temperature: "200" }
			}
		])("loads $name", async ({ saved, expected }) => {
			save({ ...KEYS, ...saved });

			const settingsService = await startApp();

			// The effort picker shows the preference at the model's nearest level, so it is only checked in the state.
			const { reasoningEffort, ...shown } = {
				geminiApiKey: KEYS.API_KEY,
				openRouterApiKey: KEYS.OPENROUTER_API_KEY,
				...expected
			};
			expect(settingsService.getSettings()).toMatchObject({ ...shown, reasoningEffort });
			expect({
				geminiApiKey: control("apiKeyInput").value,
				openRouterApiKey: control("openRouterApiKeyInput").value,
				maxTokens: control("maxTokens").value,
				temperature: control("temperature").value,
				model: control("selectedModel").value,
				imageModel: control("selectedImageModel").value,
				imageEditModel: control("selectedImageEditingModel").value,
				roleplaySuggestionModel: control("roleplaySuggestionModel").value,
				autoscroll: control<HTMLInputElement>("autoscroll").checked,
				streamResponses: control<HTMLInputElement>("streamResponses").checked,
				rpgGroupChatsProgressAutomatically: control<HTMLInputElement>("rpgGroupChatsProgressAutomatically")
					.checked,
				allowPersonaPinging: control<HTMLInputElement>("allowPersonaPinging").checked,
				dynamicGroupChatPingOnly: control<HTMLInputElement>("dynamicGroupChatPingOnly").checked,
				fullWidthChat: control<HTMLInputElement>("fullWidthChat").checked,
				enableThinking: control("enableThinkingSelect").value === "enabled",
				uiScale: [0.5, 0.75, 1, 1.25, 1.5][Number(control("uiScale").value)],
				delimiterPreset: control("delimiterPreset").value,
				customDelimiterInstructions: {
					dialogue: control("customDialogueInstruction").value,
					action: control("customActionInstruction").value,
					thought: control("customThoughtInstruction").value
				}
			}).toEqual(shown);
			expect(document.documentElement.style.fontSize).toBe(`${expected.uiScale}rem`);
			expect(document.body.classList.contains("full-width-chat")).toBe(expected.fullWidthChat);
			expect(queueSettingsPush).not.toHaveBeenCalled();
		});
	});

	describe("saving a changed control", () => {
		it.each([
			{ id: "apiKeyInput", value: "new-gemini-key", key: "API_KEY" },
			{ id: "openRouterApiKeyInput", value: "new-openrouter-key", key: "OPENROUTER_API_KEY" },
			{ id: "maxTokens", value: "4096", key: "maxTokens" },
			{ id: "temperature", value: "35", key: "TEMPERATURE" },
			{ id: "selectedModel", value: CLAUDE, key: "model" },
			{ id: "selectedImageModel", value: "seedream-5-0-pro", key: "imageModel" },
			{ id: "selectedImageEditingModel", value: "qwen", key: "imageEditModel" },
			{ id: "roleplaySuggestionModel", value: "anthropic/claude-haiku-5.5", key: "roleplaySuggestionModel" },
			{ id: "autoscroll", value: true, key: "autoscroll" },
			{ id: "streamResponses", value: true, key: "streamResponses" },
			{ id: "rpgGroupChatsProgressAutomatically", value: false, key: "rpgGroupChatsProgressAutomatically" },
			{ id: "allowPersonaPinging", value: true, key: "allowPersonaPinging" },
			{ id: "dynamicGroupChatPingOnly", value: false, key: "dynamicGroupChatPingOnly" },
			{ id: "fullWidthChat", value: false, key: "fullWidthChat" },
			{ id: "enableThinkingSelect", value: "enabled", key: "enableThinking", stored: "true" },
			{ id: "uiScale", value: "0", key: "uiScale", stored: "0.5" },
			{ id: "delimiterPreset", value: "novel", key: "delimiterPreset" },
			{
				id: "customDialogueInstruction",
				value: "Use quotes. ",
				key: "customDialogueInstruction",
				stored: "Use quotes."
			},
			{ id: "customActionInstruction", value: "Use parentheses.", key: "customActionInstruction" },
			{ id: "customThoughtInstruction", value: "Use plain prose.", key: "customThoughtInstruction" }
		])("saves #$id under $key and leaves the other settings alone", async ({ id, value, key, stored }) => {
			save(SAVED_SETTINGS);
			await startApp();

			edit(id, value);

			expect(savedSettings()).toEqual({ ...SAVED_SETTINGS, [key]: stored ?? String(value) });
			expect(queueSettingsPush).toHaveBeenLastCalledWith(DEBOUNCED_PUSH);
		});

		it.each([
			{ id: "reasoningEffort", value: "low", key: "reasoningEffort", push: DEBOUNCED_PUSH },
			{
				id: "preferPremiumEndpoint",
				value: false,
				key: "preferPremiumEndpoint",
				push: { label: "premium endpoint settings" }
			},
			{
				id: "preferPremiumImageEndpoint",
				value: false,
				key: "preferPremiumImageEndpoint",
				push: { label: "premium endpoint settings" }
			}
		])("saves #$id on its own", async ({ id, value, key, push }) => {
			save({ OPENROUTER_API_KEY: "saved-openrouter-key", model: GPT });
			await startApp();
			const storedBefore = localStorage.length;

			edit(id, value);

			expect(localStorage.getItem(key)).toBe(String(value));
			expect(localStorage.length).toBe(storedBefore + 1);
			expect(queueSettingsPush).toHaveBeenCalledTimes(1);
			expect(queueSettingsPush).toHaveBeenCalledWith(push);
		});

		// Exports and synced copies carry whatever is stored, so the first save has to store the full set.
		it("stores every setting with its default the first time one is changed", async () => {
			save({ OPENROUTER_API_KEY: "saved-openrouter-key" });
			await startApp();

			edit("autoscroll", false);

			expect(savedSettings()).toEqual({
				API_KEY: "",
				OPENROUTER_API_KEY: "saved-openrouter-key",
				maxTokens: "1000",
				TEMPERATURE: "60",
				model: "google/gemini-3.1-flash-lite",
				imageModel: DEFAULT_IMAGE_MODEL,
				imageEditModel: DEFAULT_IMAGE_EDIT_MODEL,
				roleplaySuggestionModel: "google/gemini-3.1-flash-lite",
				autoscroll: "false",
				streamResponses: "true",
				rpgGroupChatsProgressAutomatically: "false",
				allowPersonaPinging: "true",
				dynamicGroupChatPingOnly: "false",
				fullWidthChat: "false",
				enableThinking: "true",
				uiScale: "1",
				delimiterPreset: "zodiac",
				customDialogueInstruction: "",
				customActionInstruction: "",
				customThoughtInstruction: ""
			});
		});

		it("keeps the shown model when a new key makes others available", async () => {
			save({ OPENROUTER_API_KEY: "saved-openrouter-key" });
			await startApp();
			expect(control("selectedModel").value).toBe("google/gemini-3.1-flash-lite");

			edit("apiKeyInput", "new-gemini-key");

			expect(control("selectedModel").value).toBe("google/gemini-3.1-flash-lite");
		});

		it("keeps the suggestion model when the chat model changes", async () => {
			save({ OPENROUTER_API_KEY: "saved-openrouter-key", model: GPT });
			await startApp();

			edit("selectedModel", "z-ai/glm-5.4");

			expect(control("roleplaySuggestionModel").value).toBe("google/gemini-3.1-flash-lite");
			expect(localStorage.getItem("roleplaySuggestionModel")).toBe("google/gemini-3.1-flash-lite");
		});

		it("saves thinking as on when the picked model requires it", async () => {
			save({ API_KEY: "saved-gemini-key", OPENROUTER_API_KEY: "k", model: GPT, enableThinking: "false" });
			const settingsService = await startApp();

			edit("selectedModel", "x-ai/grok-4.7");

			expect(settingsService.getSettings().enableThinking).toBe(true);
			expect(control("enableThinkingSelect").disabled).toBe(true);
			expect(localStorage.getItem("enableThinking")).toBe("true");

			edit("selectedModel", GPT);

			expect(settingsService.getSettings().enableThinking).toBe(true);
			expect(control("enableThinkingSelect").disabled).toBe(false);
		});
	});

	it("does not push settings back to the cloud when they arrive from it", async () => {
		save({ OPENROUTER_API_KEY: "saved-openrouter-key", model: GPT, autoscroll: "true" });
		const settingsService = await startApp();

		save({ model: CLAUDE, autoscroll: "false" });
		settingsService.loadSettings();

		expect(settingsService.getSettings()).toMatchObject({ model: CLAUDE, autoscroll: false });
		expect(control("selectedModel").value).toBe(CLAUDE);
		expect(control<HTMLInputElement>("autoscroll").checked).toBe(false);
		expect(queueSettingsPush).not.toHaveBeenCalled();
	});

	it("keeps the saved chat model when another setting changes while no models are available", async () => {
		save({ model: CLAUDE });
		await startApp();

		edit("autoscroll", false);

		expect(localStorage.getItem("model")).toBe(CLAUDE);
	});

	it("keeps a premium user's chat model across a reload when they also have their own Gemini key", async () => {
		save({ API_KEY: "saved-gemini-key", model: CLAUDE });
		const settingsService = await startApp();
		// Until the account loads, only the Gemini key's models are available.
		expect(control("selectedModel").value).toBe("gemini-3.1-flash-lite");

		signIn("pro");

		expect(control("selectedModel").value).toBe(CLAUDE);
		expect(settingsService.getSettings().model).toBe(CLAUDE);
		expect(localStorage.getItem("model")).toBe(CLAUDE);
	});

	describe("when the model list changes after startup", () => {
		/** What ModelCatalog.service does once it has fetched a catalog with these chat models. */
		async function receiveCatalog(change: (models: ChatModelDefinition[]) => ChatModelDefinition[]): Promise<void> {
			const { applyChatCatalog } = await import("../../../src/types/Models");
			const { BUNDLED_MODEL_CATALOG } = await import("../../../src/backend-contract/bundled-model-catalog");
			const { markCatalogFresh } = await import("../../../src/utils/catalogFreshness");
			const { chat } = BUNDLED_MODEL_CATALOG;
			applyChatCatalog({ ...chat, models: change(chat.models) });
			markCatalogFresh();
			window.dispatchEvent(new CustomEvent("model-catalog-updated", { detail: {} }));
		}
		const offeredModels = () =>
			Array.from(control<HTMLSelectElement>("selectedModel").options).map((option) => option.value);

		it("offers and selects a saved model that was not in the list at startup", async () => {
			save({ OPENROUTER_API_KEY: "saved-openrouter-key", model: "new-provider/new-model" });
			const settingsService = await startApp();
			expect(offeredModels()).not.toContain("new-provider/new-model");
			edit("autoscroll", false);

			await receiveCatalog((models) => [
				...models,
				{ ...models.find((model) => model.id === GPT)!, id: "new-provider/new-model", label: "New Model" }
			]);

			expect(offeredModels()).toContain("new-provider/new-model");
			expect(control("selectedModel").value).toBe("new-provider/new-model");
			expect(settingsService.getSettings().model).toBe("new-provider/new-model");
			expect(localStorage.getItem("model")).toBe("new-provider/new-model");
		});

		it("saves the replacement of a retired model, not the one shown until the account has loaded", async () => {
			save({ API_KEY: "saved-gemini-key", model: GPT });
			const settingsService = await startApp();
			expect(control("selectedModel").value).toBe("gemini-3.1-flash-lite");

			await receiveCatalog((models) =>
				models.map((model) =>
					model.id === GPT
						? { ...model, deprecationDate: "2026-01-01T00:00:00Z", replacementModel: CLAUDE }
						: model
				)
			);
			expect(localStorage.getItem("model")).toBe(CLAUDE);

			signIn("pro");
			expect(control("selectedModel").value).toBe(CLAUDE);
			expect(settingsService.getSettings().model).toBe(CLAUDE);
		});

		it("keeps a model for premium users when only its version for own API keys is retired", async () => {
			save({ API_KEY: "saved-gemini-key", model: "gemini-3.5-flash" });
			const settingsService = await startApp();
			signIn("pro");

			await receiveCatalog((models) =>
				models.map((model) =>
					model.id === "gemini-3.5-flash"
						? {
								...model,
								deprecationDate: "2026-01-01T00:00:00Z",
								replacementModel: "gemini-3-flash-preview"
							}
						: model
				)
			);

			expect(control("selectedModel").value).toBe("google/gemini-3.5-flash");
			expect(settingsService.getSettings().model).toBe("google/gemini-3.5-flash");
		});

		it("stops offering the selected model once it leaves the list", async () => {
			save({ OPENROUTER_API_KEY: "saved-openrouter-key", model: CLAUDE });
			const settingsService = await startApp();

			await receiveCatalog((models) => models.filter((model) => model.id !== CLAUDE));

			expect(offeredModels()).not.toContain(CLAUDE);
			expect(control("selectedModel").value).toBe("google/gemini-3.1-flash-lite");
			expect(settingsService.getSettings().model).toBe("google/gemini-3.1-flash-lite");
			expect(localStorage.getItem("model")).toBe("google/gemini-3.1-flash-lite");
		});
	});

	it("reads settings and premium mode without any controls on the page", async () => {
		document.body.innerHTML = "";
		save({ model: CLAUDE, autoscroll: "false" });

		const settingsService = await import("../../../src/services/Settings.service");
		settingsService.initialize();
		expect(settingsService.getSettings()).toMatchObject({ autoscroll: false, model: "", isPremiumMode: false });

		signIn("pro");
		expect(settingsService.getSettings()).toMatchObject({ model: CLAUDE, isPremiumMode: true });

		settingsService.updateSettings({ preferPremiumEndpoint: false });
		expect(settingsService.getSettings().isPremiumMode).toBe(false);
	});
});
