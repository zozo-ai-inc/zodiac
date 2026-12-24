import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, serveModelCatalog, stubExternalTraffic, takeModelCatalogDown } from "../helpers/app";

const NEW_MODEL = {
	id: "openai/gpt-next",
	label: "GPT Next",
	provider: "openrouter",
	mega: false,
	supportsThinking: true,
	reasoningEfforts: ["low", "high"],
	supportsTemperature: true,
	supportsImageInput: true,
	supportsFileInput: false,
	supportsImageOutput: false
};

async function openApp(page: Page): Promise<void> {
	await page.goto("/");
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
}

async function openChatSettings(page: Page): Promise<void> {
	await page.locator("#btn-open-settings").click();
	await page.locator('[data-settings-target="chat"]').click();
	await expect(page.locator("#model-picker-trigger")).toBeVisible();
}

async function openModelFamily(page: Page, family: string): Promise<void> {
	await openChatSettings(page);
	await page.locator("#model-picker-trigger").click();
	await page.locator("#model-picker-family-list .model-picker-family", { hasText: family }).click();
	await expect(page.locator("#model-picker-family-title")).toHaveText(family);
}

const savedModel = (page: Page) => page.evaluate(() => localStorage.getItem("model"));

test.beforeEach(async ({ page }) => {
	await stubExternalTraffic(page, []);
	await seedLocalSettings(page);
});

test("offers a model the backend added, and still does when the backend is down on the next visit", async ({
	page
}) => {
	await serveModelCatalog(page, (catalog) => catalog.chat.models.push(NEW_MODEL));
	await openApp(page);
	await openModelFamily(page, "GPT");
	const row = page.locator(`#model-picker-model-list [data-model-id="${NEW_MODEL.id}"]`);
	await expect(row, "new model is missing from the picker").toContainText("GPT Next");

	await takeModelCatalogDown(page);
	await openApp(page);
	await openModelFamily(page, "GPT");
	await expect(row, "new model is gone after a reload without the backend").toContainText("GPT Next");
});

test("offers OpenRouter's free models without an account while the backend is down", async ({ page }) => {
	await openApp(page);
	await openModelFamily(page, "Free");

	await expect(page.locator("#model-picker-model-list .model-picker-row").first()).toBeVisible();
});

test("keeps a saved model this device does not know yet and selects it once the catalog lists it", async ({ page }) => {
	await page.addInitScript((id) => localStorage.setItem("model", id), NEW_MODEL.id);
	await openApp(page);
	await expect(page.locator("#selectedModel")).not.toHaveValue(NEW_MODEL.id);
	expect(await savedModel(page), "saved model was replaced before the catalog could confirm it is gone").toBe(
		NEW_MODEL.id
	);

	// Coming back online fetches the catalog again, as the first attempt failed.
	await serveModelCatalog(page, (catalog) => catalog.chat.models.push(NEW_MODEL));
	await page.evaluate(() => window.dispatchEvent(new Event("online")));

	await expect(page.locator("#selectedModel"), "saved model was not selected once listed").toHaveValue(NEW_MODEL.id);
	expect(await savedModel(page)).toBe(NEW_MODEL.id);
	await openChatSettings(page);
	await expect(page.locator("#model-picker-trigger")).toContainText("GPT Next");
});

test("moves the saved model to its replacement when the backend retires it", async ({ page }) => {
	await serveModelCatalog(page, (catalog) => {
		// The model seedLocalSettings saves.
		const model = catalog.chat.models.find((candidate: { id: string }) => candidate.id === "openai/gpt-5.4");
		model.deprecationDate = "2026-01-01T00:00:00Z";
		model.replacementModel = NEW_MODEL.id;
		catalog.chat.models.push(NEW_MODEL);
	});
	await openApp(page);

	await expect(page.locator("#selectedModel"), "retired model is still selected").toHaveValue(NEW_MODEL.id);
	await expect.poll(() => savedModel(page)).toBe(NEW_MODEL.id);
	await openChatSettings(page);
	await expect(page.locator("#model-picker-trigger")).toContainText("GPT Next");
});
