import { expect, test as base } from "@playwright/test";

import { PLANS } from "./plans";

export { expect };
export type { Locator, Page, Request, Route } from "@playwright/test";

/** What a signed-out visitor reads from the backend, which any test can cause just by opening the app. */
const SIGNED_OUT_READS: Record<string, unknown[]> = {
	"/rest/v1/plans": PLANS,
	// No maintenance banner.
	"/rest/v1/feature_flags": [],
	// No persona is in the marketplace.
	"/rest/v1/personas": []
};

/**
 * Playwright's `test`, for every spec to use instead: it keeps the page away from the live backend. Signed-out reads get
 * the answers above, and any other request to the backend has to be answered by the test's own `page.route()`, which
 * goes first. One that is not is blocked and fails the test.
 *
 * It covers the pages of the test's own `context`, not those of `browser.newPage()`.
 */
export const test = base.extend<{ backendGuard: void }>({
	backendGuard: [
		async ({ context }, use) => {
			const unanswered: string[] = [];
			await context.route(
				(url) => url.hostname.endsWith(".supabase.co"),
				async (route) => {
					const method = route.request().method();
					const { pathname, search } = new URL(route.request().url());
					if (method === "GET" && pathname in SIGNED_OUT_READS) {
						const headers = { "access-control-allow-origin": "*" };
						return await route.fulfill({ json: SIGNED_OUT_READS[pathname], headers });
					}
					unanswered.push(`${method} ${pathname}${search}`);
					await route.abort("blockedbyclient");
				}
			);
			await use();
			// Checked at the end, because the app catches most failed requests and carries on.
			expect(unanswered, "the test should answer every request the app sends to the backend").toEqual([]);
		},
		{ auto: true }
	]
});
