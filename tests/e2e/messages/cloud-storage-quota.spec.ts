import { expect, test, type Page, type Route } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type { PremiumEndpointV2 } from "../../../src/backend-contract/premium-endpoint";
import type * as LibraryMove from "../../../src/services/LibraryMove.service";

const SUPABASE_HOST = "hglcltvwunzynnzduauy.supabase.co";
const TEST_USER_ID = "00000000-0000-4000-8000-000000000152";

function jsonResponse(body: unknown, status = 200) {
	return {
		status,
		contentType: "application/json",
		headers: {
			"access-control-allow-origin": "*",
			"access-control-allow-headers": "authorization, apikey, content-type, x-client-info, prefer",
			"access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS"
		},
		body: JSON.stringify(body)
	};
}

async function stubSupabaseQuotaFull(page: Page): Promise<void> {
	let preferences: unknown = null;

	await page.route(`https://${SUPABASE_HOST}/**/*`, async (route: Route) => {
		const request = route.request();
		const url = new URL(request.url());

		if (request.method() === "OPTIONS") {
			await route.fulfill(jsonResponse({}));
			return;
		}

		if (url.pathname === "/auth/v1/user") {
			await route.fulfill(
				jsonResponse({
					id: TEST_USER_ID,
					email: "quota-playwright@example.test",
					aud: "authenticated",
					role: "authenticated",
					app_metadata: {},
					user_metadata: {},
					created_at: "2026-01-01T00:00:00.000Z"
				})
			);
			return;
		}

		if (url.pathname.startsWith("/rest/v1/profiles")) {
			await route.fulfill(
				jsonResponse({
					avatar: "",
					preferredName: "Quota Tester",
					systemPromptAddition: ""
				})
			);
			return;
		}

		if (url.pathname.startsWith("/rest/v1/user_subscriptions")) {
			await route.fulfill(
				jsonResponse({
					user_id: TEST_USER_ID,
					status: "active",
					plan_id: "pro",
					stripe_account: "zozoai-prod",
					current_period_end: "2026-12-31T00:00:00.000Z",
					cancel_at_period_end: false,
					stripe_customer_id: "cus_quota_playwright"
				})
			);
			return;
		}

		// The chat's title comes from here.
		if (url.pathname.startsWith("/functions/v1/handle-pro-request")) {
			await route.fulfill(
				jsonResponse({
					requestId: "quota-playwright-request",
					text: "Quota Regression Thread",
					reasoning: "",
					images: [],
					finishReason: "stop"
				} satisfies PremiumEndpointV2.Response)
			);
			return;
		}

		if (url.pathname.startsWith("/rest/v1/image_generations")) {
			await route.fulfill(jsonResponse({ user_id: TEST_USER_ID, remaining_image_generations: 0 }));
			return;
		}

		if (url.pathname.startsWith("/rest/v1/image_sub_allowance")) {
			await route.fulfill(jsonResponse({ remaining_image_generations: 0 }));
			return;
		}

		if (url.pathname.startsWith("/rest/v1/user_sync_preferences")) {
			if (request.method() !== "GET") {
				const postData = request.postData();
				if (postData) {
					const body = JSON.parse(postData) as Record<string, unknown>;
					preferences = {
						sync_enabled: body.sync_enabled,
						encryption_salt: body.encryption_salt,
						key_verification: body.key_verification,
						key_verification_iv: body.key_verification_iv
					};
				}

				await route.fulfill(jsonResponse({}));
				return;
			}

			await route.fulfill(jsonResponse(preferences));
			return;
		}

		if (url.pathname.startsWith("/rest/v1/user_sync_quotas")) {
			await route.fulfill(
				jsonResponse({
					storage_used_bytes: 9.5 * 1024 * 1024,
					storage_quota_bytes: 10 * 1024 * 1024
				})
			);
			return;
		}

		if (["/rest/v1/user_synced_chats", "/rest/v1/user_synced_personas"].includes(url.pathname)) {
			await route.fulfill(jsonResponse([]));
			return;
		}

		if (url.pathname === "/rest/v1/rpc/save_synced_chat") {
			await route.fulfill(
				jsonResponse(
					{
						code: "P0001",
						message: "Storage quota exceeded (10485761 > 10485760 bytes)"
					},
					400
				)
			);
			return;
		}

		await route.fulfill(jsonResponse({}));
	});
}

async function seedSupabaseSession(page: Page): Promise<void> {
	await page.addInitScript(
		({ supabaseHost, userId }) => {
			const projectRef = supabaseHost.split(".")[0];
			localStorage.setItem("zodiac-sync-prompt-seen", "true");
			localStorage.setItem(
				`sb-${projectRef}-auth-token`,
				JSON.stringify({
					access_token: "playwright-access-token",
					refresh_token: "playwright-refresh-token",
					expires_at: Math.floor(Date.now() / 1000) + 3600,
					expires_in: 3600,
					token_type: "bearer",
					user: {
						id: userId,
						email: "quota-playwright@example.test",
						aud: "authenticated",
						role: "authenticated",
						app_metadata: {},
						user_metadata: {}
					}
				})
			);
		},
		{ supabaseHost: SUPABASE_HOST, userId: TEST_USER_ID }
	);
}

async function turnOnCloudStorage(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const { moveToCloud } = await window.importModule<typeof LibraryMove>("/services/LibraryMove.service.ts");
		const result = await moveToCloud("playwright-encryption-password");
		if (!result.ok) {
			throw new Error(`Failed to enable Cloud Storage for quota regression test: ${result.message}`);
		}
	});
}

test("Cloud Storage quota failure after sending shows quota toast with upgrade action", async ({ page }) => {
	await stubExternalTraffic(page, [{ text: "Quota Regression Thread" }, { text: "Mocked quota reply." }]);
	await stubSupabaseQuotaFull(page);
	await seedLocalSettings(page);
	await seedSupabaseSession(page);
	await page.goto("/");
	await turnOnCloudStorage(page);

	await page.locator("#messageInput").fill("Trigger Cloud Storage quota failure");
	await page.locator("#btn-send").click();

	const toast = page.locator(".toast", { hasText: "Cloud Storage is full" });
	await expect(toast).toBeVisible();
	await expect(toast).toContainText("kept on this device and will upload once there is space");
	await expect(toast).toContainText("9.5 MB of 10 MB used (95% filled)");
	await expect(toast.locator(".toast-action")).toHaveText("See upgrade options");
});
