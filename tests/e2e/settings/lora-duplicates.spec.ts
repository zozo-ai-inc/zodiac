import { expect, test, type Page, type Route } from "../helpers/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";

const SUPABASE_HOST = "hglcltvwunzynnzduauy.supabase.co";
const LORA_URL = "https://civitai.com/models/example?modelVersionId=123";
const EQUIVALENT_LORA_URL = "https://civitai.com/models/other-link?modelVersionId=123";

const loraMetadata = {
	baseModel: "Illustrious",
	name: "Playwright LoRA",
	trainedWords: ["playwright"],
	modelVersionId: "123",
	url: LORA_URL,
	downloadUrl: "https://example.com/lora.safetensors",
	fileName: "lora.safetensors"
};

function jsonResponse(body: unknown) {
	return {
		status: 200,
		contentType: "application/json",
		headers: {
			"access-control-allow-origin": "*",
			"access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
			"access-control-allow-methods": "POST, OPTIONS"
		},
		body: JSON.stringify(body)
	};
}

async function stubLoraMetadata(page: Page): Promise<void> {
	await page.route(`https://${SUPABASE_HOST}/functions/v1/get-lora-metadata-x`, async (route: Route) => {
		if (route.request().method() === "OPTIONS") {
			await route.fulfill(jsonResponse({}));
			return;
		}

		const urls = (route.request().postDataJSON() as { urls?: string[] } | null)?.urls ?? [];
		await route.fulfill(jsonResponse(urls.map(() => loraMetadata)));
	});
}

async function openImageSettings(page: Page): Promise<void> {
	await page.locator("#btn-open-settings").click();
	await page.locator('[data-settings-target="image"]').click();
	await expect(page.locator("#lora-url-input")).toBeVisible();
}

async function storedLoras(page: Page): Promise<string[]> {
	return await page.evaluate(() => JSON.parse(localStorage.getItem("loras") ?? "[]") as string[]);
}

async function recordCleanupToasts(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const seen = new Set<Element>();
		const texts: string[] = [];
		(window as Window & { cleanupToastTexts?: string[] }).cleanupToastTexts = texts;
		new MutationObserver((mutations) => {
			for (const mutation of mutations) {
				for (const node of mutation.addedNodes) {
					if (!(node instanceof Element)) continue;
					const toasts = node.matches(".toast") ? [node] : [...node.querySelectorAll(".toast")];
					for (const toast of toasts) {
						if (seen.has(toast)) continue;
						seen.add(toast);
						texts.push(toast.textContent ?? "");
					}
				}
			}
		}).observe(document, { childList: true, subtree: true });
	});
}

async function cleanupToastCount(page: Page): Promise<number> {
	return await page.evaluate(() => {
		const texts = (window as Window & { cleanupToastTexts?: string[] }).cleanupToastTexts ?? [];
		return texts.filter((text) => text.includes("Cleaned up 1 duplicate LoRA.")).length;
	});
}

test("adds a LoRA once and warns when another URL resolves to the same version", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await stubLoraMetadata(page);
	await seedLocalSettings(page);
	await page.goto("/");
	await openImageSettings(page);

	await page.locator("#lora-url-input").fill(LORA_URL);
	await page.locator("#btn-add-lora").click();

	await expect(page.locator(".card-lora")).toHaveCount(1);
	await expect(page.locator(".toast", { hasText: "LoRA added" })).toBeVisible();

	await page.locator("#lora-url-input").fill(EQUIVALENT_LORA_URL);
	await page.locator("#btn-add-lora").click();

	await expect(page.locator(".card-lora")).toHaveCount(1);
	await expect(page.locator(".toast", { hasText: "LoRA already added" })).toBeVisible();
	expect(await storedLoras(page)).toEqual([LORA_URL]);
});

test("repairs locally stored duplicate LoRAs on startup and reports one cleanup", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await stubLoraMetadata(page);
	await seedLocalSettings(page);
	await page.addInitScript(
		(urls) => {
			localStorage.setItem("loras", JSON.stringify(urls));
		},
		[LORA_URL, LORA_URL]
	);
	await recordCleanupToasts(page);
	await page.goto("/");
	await expect.poll(() => cleanupToastCount(page), { timeout: 15_000 }).toBe(1);
	await openImageSettings(page);

	await expect(page.locator(".card-lora")).toHaveCount(1);
	expect(await storedLoras(page)).toEqual([LORA_URL]);
});

test("does not repeat the cleanup toast when cloud settings contain the same duplicates", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await stubLoraMetadata(page);
	await seedLocalSettings(page);
	await page.addInitScript(
		(urls) => {
			localStorage.setItem("loras", JSON.stringify(urls));
		},
		[LORA_URL, LORA_URL]
	);
	await recordCleanupToasts(page);
	await page.goto("/");
	await expect.poll(() => cleanupToastCount(page), { timeout: 15_000 }).toBe(1);
	await openImageSettings(page);

	await page.evaluate(
		(urls) => {
			localStorage.setItem("loras", JSON.stringify(urls));
			window.dispatchEvent(new CustomEvent("cloud-settings-applied", { detail: {} }));
		},
		[LORA_URL, EQUIVALENT_LORA_URL]
	);

	await expect.poll(() => storedLoras(page), { timeout: 15_000 }).toEqual([LORA_URL]);
	await expect(page.locator(".card-lora")).toHaveCount(1);
	expect(await cleanupToastCount(page)).toBe(1);
});
