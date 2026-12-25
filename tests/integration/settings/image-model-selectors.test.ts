import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_STORAGE_KEYS } from "../../../src/constants/SettingsStorageKeys";
import { DEFAULT_IMAGE_EDIT_MODEL, DEFAULT_IMAGE_MODEL, IMAGE_MODELS } from "../../../src/constants/ImageModels";
import { bootstrapAppDom } from "../../helpers/dom";

vi.mock("../../../src/services/Supabase.service", () => ({
	isImageGenerationAvailable: vi.fn(async () => ({ enabled: true, type: "all" }))
}));

vi.mock("../../../src/services/CloudSettings.service", () => ({
	SETTINGS_PUSH_DEBOUNCE_MS: 0,
	queueSettingsPush: vi.fn()
}));

function bootstrapSettingsDom(): void {
	bootstrapAppDom();
}

function selectValues(selector: string): string[] {
	const select = document.querySelector<HTMLSelectElement>(selector);
	return Array.from(select?.options ?? []).map((option) => option.value);
}

describe("image model selectors", () => {
	// Each test re-imports the selector modules, which register window listeners on import.
	// Track and remove them per test so stale listeners (bound to detached selects from a
	// prior import) don't accumulate across cases.
	const trackedListeners: Array<[string, EventListener]> = [];
	let addEventListenerSpy: ReturnType<typeof vi.spyOn> | undefined;

	beforeEach(() => {
		vi.resetModules();
		localStorage.clear();
		bootstrapSettingsDom();

		trackedListeners.length = 0;
		const originalAddEventListener = window.addEventListener.bind(window);
		addEventListenerSpy = vi.spyOn(window, "addEventListener").mockImplementation(((
			type: string,
			listener: EventListenerOrEventListenerObject,
			options?: boolean | AddEventListenerOptions
		) => {
			trackedListeners.push([type, listener as EventListener]);
			originalAddEventListener(type, listener as EventListener, options);
		}) as typeof window.addEventListener);
	});

	afterEach(() => {
		addEventListenerSpy?.mockRestore();
		for (const [type, listener] of trackedListeners) {
			window.removeEventListener(type, listener);
		}
	});

	it("populates empty image model selects from the model catalog", async () => {
		await import("../../../src/components/static/ImageModelSelector.component");
		await import("../../../src/components/static/ImageEditModelSelector.component");

		expect(selectValues("#selectedImageModel")).toEqual(
			IMAGE_MODELS.filter((model) => model.generation).map((model) => model.id)
		);
		expect(selectValues("#selectedImageEditingModel")).toEqual(
			IMAGE_MODELS.filter((model) => model.editing).map((model) => model.id)
		);
	});

	it("shows all image models regardless of premium endpoint preferences", async () => {
		// Visibility is no longer provider-gated: every model is shown and the send path
		// validates the route. Turning both premium toggles off must not hide any option.
		localStorage.setItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT, "false");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_IMAGE_ENDPOINT, "false");

		await import("../../../src/components/static/ImageModelSelector.component");
		await import("../../../src/components/static/ImageEditModelSelector.component");

		expect(selectValues("#selectedImageModel")).toEqual(
			IMAGE_MODELS.filter((model) => model.generation).map((model) => model.id)
		);
		expect(selectValues("#selectedImageEditingModel")).toEqual(
			IMAGE_MODELS.filter((model) => model.editing).map((model) => model.id)
		);
	});

	it("replaces unknown saved image models on screen, and in storage once a fresh catalog confirms they are gone", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_MODEL, "missing-generation-model");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL, "missing-editing-model");

		await import("../../../src/components/static/ImageModelSelector.component");
		await import("../../../src/components/static/ImageEditModelSelector.component");
		const settingsService = await import("../../../src/services/Settings.service");

		settingsService.loadSettings();

		expect(document.querySelector<HTMLSelectElement>("#selectedImageModel")?.value).toBe(DEFAULT_IMAGE_MODEL);
		expect(document.querySelector<HTMLSelectElement>("#selectedImageEditingModel")?.value).toBe(
			DEFAULT_IMAGE_EDIT_MODEL
		);
		// They could be models that this catalog is too old to list.
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.IMAGE_MODEL)).toBe("missing-generation-model");
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL)).toBe("missing-editing-model");

		const { markCatalogFresh } = await import("../../../src/utils/catalogFreshness");
		markCatalogFresh();
		settingsService.loadSettings();

		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.IMAGE_MODEL)).toBe(DEFAULT_IMAGE_MODEL);
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL)).toBe(DEFAULT_IMAGE_EDIT_MODEL);
	});

	it("selects and saves held image models once the catalog lists them", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_MODEL, "example/new-image-model");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL, "example/new-image-model");
		await import("../../../src/components/static/ImageModelSelector.component");
		await import("../../../src/components/static/ImageEditModelSelector.component");
		const settingsService = await import("../../../src/services/Settings.service");
		settingsService.initialize();
		// Saving another setting keeps the saved picks, not the models shown in their place.
		settingsService.updateSettings({ autoscroll: false });

		const { applyImageCatalog } = await import("../../../src/constants/ImageModels");
		const { BUNDLED_MODEL_CATALOG } = await import("../../../src/backend-contract/bundled-model-catalog");
		const { markCatalogFresh } = await import("../../../src/utils/catalogFreshness");
		applyImageCatalog({
			...BUNDLED_MODEL_CATALOG.images,
			models: [
				...BUNDLED_MODEL_CATALOG.images.models,
				{
					id: "example/new-image-model",
					label: "New Image Model",
					providers: ["EDGE"],
					generation: true,
					editing: true,
					promptType: "SEMANTIC",
					maxInputImages: 2
				}
			]
		});
		markCatalogFresh();
		window.dispatchEvent(new Event("model-catalog-updated"));

		for (const [selector, storageKey] of [
			["#selectedImageModel", SETTINGS_STORAGE_KEYS.IMAGE_MODEL],
			["#selectedImageEditingModel", SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL]
		]) {
			expect(document.querySelector<HTMLSelectElement>(selector)?.value).toBe("example/new-image-model");
			expect(localStorage.getItem(storageKey)).toBe("example/new-image-model");
		}
	});

	it("lets a pick that sync brings in take the place of a held one", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_MODEL, "example/new-image-model");
		await import("../../../src/components/static/ImageModelSelector.component");
		const settingsService = await import("../../../src/services/Settings.service");
		settingsService.loadSettings();

		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_MODEL, "seedream-4-5");
		settingsService.loadSettings();
		const { markCatalogFresh } = await import("../../../src/utils/catalogFreshness");
		markCatalogFresh();
		window.dispatchEvent(new Event("model-catalog-updated"));

		expect(document.querySelector<HTMLSelectElement>("#selectedImageModel")?.value).toBe("seedream-4-5");
	});

	it("keeps dedicated image model settings restored by sync", async () => {
		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_MODEL, "gemini-3-pro-image-preview");
		localStorage.setItem(SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL, "gemini-3.1-flash-image-preview");

		await import("../../../src/components/static/ImageModelSelector.component");
		await import("../../../src/components/static/ImageEditModelSelector.component");
		const settingsService = await import("../../../src/services/Settings.service");

		settingsService.loadSettings();

		expect(document.querySelector<HTMLSelectElement>("#selectedImageModel")?.value).toBe(
			"gemini-3-pro-image-preview"
		);
		expect(document.querySelector<HTMLSelectElement>("#selectedImageEditingModel")?.value).toBe(
			"gemini-3.1-flash-image-preview"
		);
	});
});
