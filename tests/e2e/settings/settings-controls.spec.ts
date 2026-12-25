import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type * as AppEvents from "../../../src/events/index";

async function openSettingsPage(page: Page, target: string): Promise<void> {
	if (!(await page.locator("#settings-sidebar").isVisible())) await page.locator("#btn-open-settings").click();
	const back = page.getByRole("button", { name: "Back to settings", exact: true });
	if (await back.isVisible()) await back.click();
	await page.locator(`[data-settings-target="${target}"]`).click();
	await expect(page.locator(`[data-settings-page="${target}"]`)).toBeVisible();
}

async function waitForApp(page: Page): Promise<void> {
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
}

async function openApp(page: Page): Promise<void> {
	await stubExternalTraffic(page, []);
	await seedLocalSettings(page);
	// seedLocalSettings runs on every load, so the reload below has to put back what the test saved.
	await page.addInitScript(() => {
		const saved = sessionStorage.getItem("saved-settings");
		if (!saved) return;
		for (const [key, value] of Object.entries(JSON.parse(saved) as Record<string, string>)) {
			localStorage.setItem(key, value);
		}
	});
	await page.goto("/");
	await waitForApp(page);
}

async function reloadWithSavedSettings(page: Page): Promise<void> {
	await page.evaluate(() => sessionStorage.setItem("saved-settings", JSON.stringify({ ...localStorage })));
	await page.reload();
	await waitForApp(page);
}

test("settings changed in the panel are applied and still shown after a reload", async ({ page }) => {
	await openApp(page);

	await openSettingsPage(page, "chat");
	await page.locator("#maxTokens").fill("4096");
	await page.locator("#temperature").fill("125");
	await expect(page.locator("#label-temperature")).toHaveText("1.25");

	await openSettingsPage(page, "personalisation");
	await page.locator("#fullWidthChat").check();
	await page.locator(".stepped-slider:has(#uiScale) [data-value='3']").click();
	await expect(page.locator("body")).toHaveClass(/full-width-chat/);
	await page.locator("#delimiterPreset").selectOption("novel");
	await expect(page.locator("#delimiterPreviewAction")).toHaveText("Action: *leans against the doorframe*");
	await page.locator("#delimiterPreset").selectOption("custom");
	// Typed key by key: the space before each next word must survive the save after every keystroke.
	await page.locator("#customActionInstruction").pressSequentially("Wrap actions in brackets.");
	await expect(page.locator("#customActionInstruction"), "typing was changed while saving").toHaveValue(
		"Wrap actions in brackets."
	);

	await reloadWithSavedSettings(page);

	await expect(page.locator("body"), "full width chat was lost").toHaveClass(/full-width-chat/);
	expect(await page.evaluate(() => document.documentElement.style.fontSize)).toBe("1.25rem");
	await openSettingsPage(page, "chat");
	await expect(page.locator("#maxTokens"), "max tokens was lost").toHaveValue("4096");
	await expect(page.locator("#temperature"), "temperature was lost").toHaveValue("125");
	await expect(page.locator("#label-temperature")).toHaveText("1.25");
	await openSettingsPage(page, "personalisation");
	await expect(page.locator("#fullWidthChat")).toBeChecked();
	await expect(page.locator(".stepped-slider:has(#uiScale) .stepped-slider-btn.active")).toHaveText("1.25x");
	await expect(page.locator("#delimiterPreset")).toHaveValue("custom");
	await expect(page.locator("#customActionInstruction")).toHaveValue("Wrap actions in brackets.");
	await expect(page.locator("#delimiterPreview")).toBeHidden();
});

// The cloud is stood in for by what a pull leaves behind: new values in storage and the pulled event.
// Downloading and decrypting them is CloudSettings.service's part and is not covered here.
test("settings pulled from the cloud update an open settings panel", async ({ page }) => {
	await openApp(page);
	await openSettingsPage(page, "personalisation");
	await expect(page.locator("#autoscroll")).toBeChecked();

	await page.evaluate(async () => {
		const { dispatchAppEvent } = await window.importModule<typeof AppEvents>("/events/index.ts");
		localStorage.setItem("autoscroll", "false");
		localStorage.setItem("uiScale", "0.75");
		localStorage.setItem("model", "anthropic/claude-opus-4.8");
		localStorage.setItem("TEMPERATURE", "90");
		dispatchAppEvent("cloud-settings-applied", {});
	});

	await expect(page.locator("#autoscroll"), "the open panel still shows the old value").not.toBeChecked();
	await expect(page.locator(".stepped-slider:has(#uiScale) .stepped-slider-btn.active")).toHaveText("0.75x");
	expect(await page.evaluate(() => document.documentElement.style.fontSize)).toBe("0.75rem");
	await openSettingsPage(page, "chat");
	await expect(page.locator("#model-picker-trigger")).toContainText("Claude Opus 4.8");
	await expect(page.locator("#label-temperature")).toHaveText("0.90");
});
