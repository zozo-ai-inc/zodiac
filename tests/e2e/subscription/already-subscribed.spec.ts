import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type * as OverlayService from "../../../src/services/Overlay.service";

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
async function signInUserWhoSubscribesElsewhere(page: Page): Promise<void> {
	let isSubscribed = false;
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
			isSubscribed = true;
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
			return await answer(isSubscribed ? [subscription] : []);
		}
		if (pathname === "/rest/v1/profiles") {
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
}

/** Confirms the offer and expects the portal in a new tab. */
async function acceptCustomerPortal(page: Page): Promise<void> {
	await expect(page.locator("#dialog-message"), "the user should be told they already subscribe").toContainText(
		"already have an active subscription"
	);
	const portal = page.waitForEvent("popup");
	await page.locator("#btn-dialog-ok").click();
	await expect(await portal).toHaveURL(PORTAL_URL);
	await expect(page.getByText("Checkout Failed")).toHaveCount(0);
}

test("subscribing offers the customer portal when the server says the user already subscribes", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await seedLocalSettings(page);
	await signInUserWhoSubscribesElsewhere(page);
	await page.goto("/");
	await page.evaluate(async () => {
		const overlayService = await window.importModule<typeof OverlayService>("/services/Overlay.service.ts");
		overlayService.show("form-subscription");
	});
	const subscribe = page.locator("#btn-subscribe-pro-plus");
	await subscribe.click();

	await acceptCustomerPortal(page);
	await expect(subscribe, "the plan buttons should not stay disabled").toBeEnabled();
});

test("onboarding continues with the account when the server says the user already subscribes", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await seedLocalSettings(page);
	await signInUserWhoSubscribesElsewhere(page);
	await page.addInitScript(() => localStorage.removeItem("onboardingCompleted"));
	await page.goto("/");
	await page.locator("#onboarding-btn-easy").click();
	await page.locator("#onboarding-btn-theme-continue").click();
	await page.locator("#onboarding-btn-choose-subscription").click();
	await page.locator("#onboarding-btn-confirm-continue").click();
	await page.locator("#btn-subscribe-pro-plus").click();
	const finish = page.locator("#onboarding-btn-finish");
	await finish.click();

	await acceptCustomerPortal(page);
	await expect(page.locator("#onboarding-account-tier-badge")).toHaveText("Pro");

	// The plan picked earlier is dropped, so finishing now doesn't ask for the same checkout again.
	await page.locator("#onboarding-btn-continue-with-account").click();
	await page.locator("#onboarding-btn-cloud-storage-skip").click();
	await finish.click();
	await expect(page.locator("#onboarding-overlay")).toBeHidden();
});
