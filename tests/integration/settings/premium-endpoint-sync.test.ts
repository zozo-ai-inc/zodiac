import { beforeEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_STORAGE_KEYS } from "../../../src/constants/SettingsStorageKeys";
import { bootstrapAppDom } from "../../helpers/dom";

vi.mock("../../../src/services/Supabase.service", () => ({
	getSubscriptionTier: vi.fn(() => "pro"),
	isImageGenerationAvailable: vi.fn(async () => ({ enabled: true, type: "all" }))
}));

vi.mock("../../../src/services/ApiKeyValidation.service", () => ({
	validateGeminiApiKey: vi.fn(),
	validateOpenRouterApiKey: vi.fn()
}));

vi.mock("../../../src/services/CloudSettings.service", () => ({
	isCloudStorageOpen: vi.fn(() => true),
	applySyncedSettingsToLocalStorage: vi.fn(async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT, "false");
		return true;
	}),
	queueSettingsPush: vi.fn()
}));

function bootstrapSettingsDom(): void {
	bootstrapAppDom();
}

describe("premium endpoint synced settings", () => {
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		localStorage.clear();
		bootstrapSettingsDom();
	});

	it("rehydrates the premium endpoint toggle after synced settings replace stale local state", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT, "true");

		const apiKeyInputComponent = await import("../../../src/components/static/ApiKeyInput.component");
		const settingsService = await import("../../../src/services/Settings.service");
		const cloudSettings = await import("../../../src/services/CloudSettings.service");
		const toggle = document.querySelector<HTMLInputElement>("#preferPremiumEndpoint");

		expect(toggle?.checked).toBe(true);
		expect(apiKeyInputComponent.shouldPreferPremiumEndpoint()).toBe(true);

		await cloudSettings.applySyncedSettingsToLocalStorage();
		settingsService.loadSettings();

		expect(apiKeyInputComponent.shouldPreferPremiumEndpoint()).toBe(false);
		expect(toggle?.checked).toBe(false);
	});

	it("pushes synced settings when the user changes the premium endpoint toggle", async () => {
		const apiKeyInputComponent = await import("../../../src/components/static/ApiKeyInput.component");
		const cloudSettings = await import("../../../src/services/CloudSettings.service");
		const toggle = document.querySelector<HTMLInputElement>("#preferPremiumEndpoint");

		expect(apiKeyInputComponent.shouldPreferPremiumEndpoint()).toBe(true);

		toggle!.checked = false;
		toggle!.dispatchEvent(new Event("change", { bubbles: true }));

		expect(apiKeyInputComponent.shouldPreferPremiumEndpoint()).toBe(false);
		expect(cloudSettings.queueSettingsPush).toHaveBeenCalledTimes(1);
		expect(cloudSettings.queueSettingsPush).toHaveBeenLastCalledWith({ label: "premium endpoint settings" });
	});

	it("waits for synced settings to pull before pushing a paid account premium endpoint default", async () => {
		const apiKeyInputComponent = await import("../../../src/components/static/ApiKeyInput.component");
		const cloudSettings = await import("../../../src/services/CloudSettings.service");

		window.dispatchEvent(new CustomEvent("auth-state-changed", { detail: { loggedIn: true, subscription: {} } }));

		expect(apiKeyInputComponent.shouldPreferPremiumEndpoint()).toBe(true);
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT)).toBeNull();
		expect(cloudSettings.queueSettingsPush).not.toHaveBeenCalled();

		window.dispatchEvent(new CustomEvent("cloud-settings-applied", { detail: {} }));

		expect(apiKeyInputComponent.shouldPreferPremiumEndpoint()).toBe(true);
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT)).toBe("true");
		expect(cloudSettings.queueSettingsPush).toHaveBeenCalledTimes(1);
		expect(cloudSettings.queueSettingsPush).toHaveBeenLastCalledWith({ label: "premium endpoint settings" });
	});

	it("does not overwrite a pulled premium endpoint preference with the paid account default", async () => {
		const apiKeyInputComponent = await import("../../../src/components/static/ApiKeyInput.component");
		const cloudSettings = await import("../../../src/services/CloudSettings.service");

		window.dispatchEvent(new CustomEvent("auth-state-changed", { detail: { loggedIn: true, subscription: {} } }));
		localStorage.setItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT, "false");
		window.dispatchEvent(new CustomEvent("cloud-settings-applied", { detail: {} }));

		expect(apiKeyInputComponent.shouldPreferPremiumEndpoint()).toBe(false);
		expect(cloudSettings.queueSettingsPush).not.toHaveBeenCalled();
	});

	it("treats the image endpoint preference as off without hosted access so image routing falls to BYOK", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_IMAGE_ENDPOINT, "true");

		const apiKeyInputComponent = await import("../../../src/components/static/ApiKeyInput.component");
		const supabaseService = await import("../../../src/services/Supabase.service");
		const imageToggle = document.querySelector<HTMLDivElement>("#prefer-premium-image-endpoint-toggle")!;
		const refreshImageCredits = () =>
			window.dispatchEvent(new CustomEvent("image-generation-record-refreshed", { detail: {} }));

		// The account has image credits -> honors the stored preference.
		vi.mocked(supabaseService.isImageGenerationAvailable).mockResolvedValue({ enabled: true, type: "all" });
		refreshImageCredits();
		await vi.waitFor(() => expect(imageToggle.classList.contains("hidden")).toBe(false));
		expect(apiKeyInputComponent.shouldPreferPremiumImageEndpoint()).toBe(true);

		// No credits, so the edge route is unusable -> reads as off regardless of the stored "true".
		vi.mocked(supabaseService.isImageGenerationAvailable).mockResolvedValue({ enabled: true, type: "google_only" });
		refreshImageCredits();
		await vi.waitFor(() => expect(imageToggle.classList.contains("hidden")).toBe(true));
		expect(apiKeyInputComponent.shouldPreferPremiumImageEndpoint()).toBe(false);
	});

	it("reapplies model-driven thinking constraints after synced settings replace stale local state", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.API_KEY, "local-gemini-key");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.MODEL, "gemini-3-flash-preview");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.ENABLE_THINKING, "false");

		await import("../../../src/components/static/ModelSelector.component");
		await import("../../../src/components/static/ThinkingSelector.component");
		await import("../../../src/components/static/ReasoningEffortSelect.component");
		const settingsService = await import("../../../src/services/Settings.service");

		settingsService.loadSettings();

		const modelSelect = document.querySelector<HTMLSelectElement>("#selectedModel");
		const thinkingSelect = document.querySelector<HTMLSelectElement>("#enableThinkingSelect");
		const reasoningEffort = document.querySelector<HTMLSelectElement>("#reasoningEffort");
		const thinkingHint = document.querySelector<HTMLDivElement>("#thinking-required-hint");

		expect(modelSelect?.value).toBe("gemini-3-flash-preview");
		expect(thinkingSelect?.value).toBe("disabled");
		expect(thinkingSelect?.disabled).toBe(false);
		expect(reasoningEffort?.disabled).toBe(true);

		localStorage.setItem(SETTINGS_STORAGE_KEYS.MODEL, "gemini-3.1-pro-preview");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.ENABLE_THINKING, "false");

		settingsService.loadSettings();

		expect(modelSelect?.value).toBe("gemini-3.1-pro-preview");
		expect(thinkingSelect?.value).toBe("enabled");
		expect(thinkingSelect?.disabled).toBe(true);
		expect(reasoningEffort?.disabled).toBe(false);
		expect(thinkingHint?.style.display).toBe("");
		expect(thinkingHint?.textContent).toBe("Thinking is required for the selected model.");
	});

	// Covers frontend rehydration only: the sync boundary is mocked because the reasoning effort syncs as a plain
	// settings key, like the others in SYNCABLE_SETTINGS_KEYS. If its remote storage ever changes (its own column,
	// a server-side default or validation, a migration from the old thinkingBudget key), add a live Supabase test
	// for the sync layer as well.
	it("shows a synced reasoning effort at the selected model's nearest level without rewriting the preference", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.API_KEY, "local-gemini-key");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.MODEL, "gemini-3-flash-preview");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.REASONING_EFFORT, "low");

		await import("../../../src/components/static/ModelSelector.component");
		await import("../../../src/components/static/ThinkingSelector.component");
		await import("../../../src/components/static/ReasoningEffortSelect.component");
		const settingsService = await import("../../../src/services/Settings.service");
		settingsService.loadSettings();

		const reasoningEffort = document.querySelector<HTMLSelectElement>("#reasoningEffort");
		const optionValues = () => Array.from(reasoningEffort?.options ?? []).map((option) => option.value);

		expect(reasoningEffort?.value).toBe("low");

		// synced settings from another device replace the model and the preference, then reload the UI
		localStorage.setItem(SETTINGS_STORAGE_KEYS.MODEL, "gemini-3.1-pro-preview");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.REASONING_EFFORT, "max");
		settingsService.loadSettings();

		expect(optionValues()).toEqual(["low", "medium", "high"]);
		expect(reasoningEffort?.value).toBe("high");
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.REASONING_EFFORT)).toBe("max");
	});
});
