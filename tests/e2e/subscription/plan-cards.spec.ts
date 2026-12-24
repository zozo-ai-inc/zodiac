import { expect, test, type Page } from "@playwright/test";
import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type * as AppEvents from "../../../src/events/index";
import type * as OverlayService from "../../../src/services/Overlay.service";

const PLANS_URL = "https://hglcltvwunzynnzduauy.supabase.co/rest/v1/plans*";
const GB = 1024 ** 3;

// Not today's amounts, so that these can only come from the response.
const PLANS = [
	{
		id: "pro",
		image_credits_per_month: 61,
		image_credits_unlimited: false,
		mega_credits_per_month: 122,
		mega_credits_unlimited: false,
		storage_bytes: 7 * GB,
		for_sale: true
	},
	{
		id: "pro_plus",
		image_credits_per_month: 1234,
		image_credits_unlimited: false,
		mega_credits_per_month: null,
		mega_credits_unlimited: true,
		storage_bytes: 512 * GB,
		for_sale: true
	},
	{
		id: "max",
		image_credits_per_month: null,
		image_credits_unlimited: true,
		mega_credits_per_month: null,
		mega_credits_unlimited: true,
		storage_bytes: 2048 * GB,
		for_sale: true
	}
];

async function servePlans(page: Page, plans: unknown[] | null): Promise<void> {
	await page.route(PLANS_URL, async (route) => {
		const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
		if (!plans) return await route.fulfill({ status: 503, headers, body: "" });
		await route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify(plans) });
	});
}

async function openPlans(page: Page): Promise<void> {
	await page.goto("/");
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
	await page.evaluate(async () => {
		const overlayService = await window.importModule<typeof OverlayService>("/services/Overlay.service.ts");
		overlayService.show("form-subscription");
	});
	await expect(page.locator("#form-subscription")).toBeVisible();
}

async function expectCard(page: Page, id: string, megaCredits: string, imageCredits: string, storage: string) {
	const card = page.locator(`#${id}`);
	const stats = card.locator(".subscription-stat");
	await expect(stats.filter({ hasText: "Mega Credits" }).locator("strong")).toHaveText(megaCredits);
	await expect(stats.filter({ hasText: "Image Credits" }).locator("strong")).toHaveText(imageCredits);
	await expect(card.locator(".subscription-plan-pill").first()).toHaveText(storage);
}

test("plan cards show what the backend says each plan includes, monthly and yearly", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await servePlans(page, PLANS);
	await seedLocalSettings(page);
	await openPlans(page);

	// Credits come monthly on both, so switching the billing interval doesn't change them.
	for (const billing of ["monthly", "yearly"]) {
		await page.locator(`#form-subscription [data-billing-option="${billing}"]`).click();
		await expectCard(page, "profile-pro-card", "122 / month", "61 / month", "7GB");
		await expectCard(page, "profile-pro-plus-card", "Unlimited", "1,234 / month", "512GB");
		await expectCard(page, "profile-max-card", "Unlimited", "Unlimited", "2TB");
	}
});

test("plan cards keep the last known amounts when the backend is unreachable", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await servePlans(page, PLANS);
	await seedLocalSettings(page);
	await openPlans(page);
	await expectCard(page, "profile-pro-card", "122 / month", "61 / month", "7GB");

	await page.unroute(PLANS_URL);
	await servePlans(page, null);
	await openPlans(page);
	await expectCard(page, "profile-pro-card", "122 / month", "61 / month", "7GB");
});

test("a plan that isn't for sale is hidden, except from its subscribers", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await servePlans(
		page,
		PLANS.map((plan) => ({ ...plan, for_sale: plan.id !== "max" }))
	);
	await seedLocalSettings(page);
	await openPlans(page);

	const maxCard = page.locator("#profile-max-card");
	await expect(page.locator("#profile-pro-card")).toBeVisible();
	await expect(maxCard).toBeHidden();

	const setTier = (tier: "pro" | "max") =>
		page.evaluate(async (currentTier) => {
			const { dispatchAppEvent } = await window.importModule<typeof AppEvents>("/events/index.ts");
			dispatchAppEvent("subscription-updated", { tier: currentTier });
		}, tier);
	await setTier("pro");
	await expect(maxCard).toBeHidden();
	await setTier("max");
	await expect(maxCard).toBeVisible();
	await expectCard(page, "profile-max-card", "Unlimited", "Unlimited", "2TB");
});
