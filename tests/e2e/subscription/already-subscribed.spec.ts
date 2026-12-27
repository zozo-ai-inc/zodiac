import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type * as OverlayService from "../../../src/services/Overlay.service";
import type * as SettingsService from "../../../src/services/Settings.service";

const PROJECT = "hglcltvwunzynnzduauy";
const USER = {
	id: "00000000-0000-4000-8000-000000000127",
	email: "already-subscribed@example.test",
	aud: "authenticated",
	role: "authenticated",
	app_metadata: {},
	user_metadata: {}
};
const PORTAL_URL = "https://billing.stripe.test/portal";

/**
 * Signs in a user whose subscription starts elsewhere, for example in another tab: the app reads "no subscription" right
 * until it asks for a checkout, and the server then refuses that.
 */
async function signInUserWhoSubscribesElsewhere(page: Page) {
	const server = { checkoutRequests: 0, failProfileReads: false };
	await page
		.context()
		.route("https://billing.stripe.test/**", (route) =>
			route.fulfill({ status: 200, contentType: "text/html", body: "<title>Customer portal</title>" })
		);
	await page.route(`https://${PROJECT}.supabase.co/**`, async (route) => {
		const { pathname } = new URL(route.request().url());
		const answer = (body: unknown, status = 200) =>
			route.fulfill({
				status,
				contentType: "application/json",
				headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
				body: JSON.stringify(body)
			});

		if (route.request().method() === "OPTIONS") return await answer({});
		if (pathname === "/functions/v1/get-model-catalog") return await answer({}, 503);
		if (pathname === "/functions/v1/stripe") {
			server.checkoutRequests++;
			return await answer({ error: "You already have a subscription.", code: "ALREADY_SUBSCRIBED" }, 409);
		}
		if (pathname === "/functions/v1/return-stripe-customer-portal") return await answer({ url: PORTAL_URL });
		if (pathname === "/auth/v1/user") return await answer(USER);
		if (pathname === "/rest/v1/user_subscriptions") {
			const subscription = {
				user_id: USER.id,
				status: "active",
				plan_id: "pro",
				stripe_account: "zozoai-prod",
				current_period_end: "2099-12-31T00:00:00.000Z",
				cancel_at_period_end: false
			};
			return await answer(server.checkoutRequests > 0 ? [subscription] : []);
		}
		if (pathname === "/rest/v1/profiles") {
			if (server.failProfileReads) return await answer({ message: "unavailable" }, 500);
			return await answer({ avatar: "", preferredName: "Tester", systemPromptAddition: "" });
		}
		return await answer(pathname.startsWith("/rest/v1/") ? [] : {});
	});
	await page.addInitScript(
		({ project, user }) => {
			localStorage.setItem("zodiac-sync-prompt-seen", "true");
			localStorage.setItem(
				`sb-${project}-auth-token`,
				JSON.stringify({
					access_token: "playwright-access-token",
					refresh_token: "playwright-refresh-token",
					expires_at: Math.floor(Date.now() / 1000) + 3600,
					expires_in: 3600,
					token_type: "bearer",
					user
				})
			);
		},
		{ project: PROJECT, user: USER }
	);
	return server;
}

/** The app says that the user already subscribes, and knows it itself from then on. */
async function expectCustomerPortalOffer(page: Page): Promise<void> {
	await expect(page.locator("#dialog-message"), "the user should be told they already subscribe").toContainText(
		"already have an active subscription"
	);
	await expect(page.getByText("Checkout Failed")).toHaveCount(0);
	await expect(page.locator("#subscription-badge"), "the app should stop treating them as Free").toHaveText("Pro");
}

test("subscribing offers the customer portal when the server says the user already subscribes", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await seedLocalSettings(page);
	const server = await signInUserWhoSubscribesElsewhere(page);
	await page.goto("/");
	// The onboarding component hides the plans while the app starts.
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
	await page.evaluate(async () => {
		const overlayService = await window.importModule<typeof OverlayService>("/services/Overlay.service.ts");
		overlayService.show("form-subscription");
	});
	const subscribe = page.locator("#btn-subscribe-pro-plus");
	await subscribe.dblclick();

	await expectCustomerPortalOffer(page);
	const portal = page.waitForEvent("popup");
	await page.locator("#btn-dialog-ok").click();
	await expect(await portal).toHaveURL(PORTAL_URL);
	await expect(subscribe, "the plan buttons should not stay disabled").toBeEnabled();
	expect(server.checkoutRequests, "a double click should ask for one checkout").toBe(1);
});

test("onboarding continues with the account when the server says the user already subscribes", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await seedLocalSettings(page);
	const server = await signInUserWhoSubscribesElsewhere(page);
	await page.addInitScript(() => localStorage.removeItem("onboardingCompleted"));
	await page.goto("/");
	await page.locator("#onboarding-btn-easy").click();
	await page.locator("#onboarding-btn-theme-continue").click();
	await page.locator("#onboarding-btn-choose-subscription").click();
	await page.locator("#onboarding-btn-confirm-continue").click();
	await page.locator("#btn-subscribe-pro-plus").click();
	// The profile is only read for its picture, so the user continues without it.
	server.failProfileReads = true;
	const finish = page.locator("#onboarding-btn-finish");
	await finish.dblclick();

	// Declined, because coming back from the portal's tab refreshes the app by itself.
	await expectCustomerPortalOffer(page);
	await page.locator("#btn-dialog-cancel").click();
	await expect(page.locator("#onboarding-account-tier-badge")).toHaveText("Pro");
	await page.locator("#onboarding-btn-continue-with-account").click();
	await page.locator("#onboarding-btn-cloud-storage-skip").click();
	await finish.click();
	await expect(page.locator("#onboarding-overlay")).toBeHidden();

	expect(server.checkoutRequests, "finishing should not ask for the refused checkout again").toBe(1);
	const model = await page.evaluate(async () => {
		const settings = await window.importModule<typeof SettingsService>("/services/Settings.service.ts");
		return settings.getSettings().model;
	});
	expect(model, "a subscriber should end up with a model to chat with").not.toBe("");
});
