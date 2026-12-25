import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";

// The entry script fails before any app code runs, the other one inside the app's own startup code.
const STARTUP_SCRIPTS = ["main.ts", "app.ts"];

/** Answers a script with a 404 while `isMissing` says so, as during a deploy whose files are not all available yet. */
async function serveScriptAsMissing(page: Page, script: string, isMissing: () => boolean): Promise<void> {
	await page.route(
		(url) => url.pathname === `/${script}`,
		(route) => (isMissing() ? route.fulfill({ status: 404, contentType: "text/html", body: "" }) : route.fallback())
	);
}

function countPageLoads(page: Page): () => number {
	let loads = 0;
	page.on("request", (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads++;
	});
	return () => loads;
}

for (const script of STARTUP_SCRIPTS) {
	test(`the app starts by itself after ${script} was missing once`, async ({ page }) => {
		await stubExternalTraffic(page, []);
		await seedLocalSettings(page);
		const pageLoads = countPageLoads(page);
		await serveScriptAsMissing(page, script, () => pageLoads() === 1);
		await page.goto("/");

		// Covers the pause before the reload and a second full start, which takes a while on a busy machine.
		await expect(page.locator("#main-container"), "the app should not stay stuck on loading").toHaveAttribute(
			"aria-busy",
			"false",
			{ timeout: 15_000 }
		);
		await expect(page.locator("#startup-error")).toBeHidden();
		expect(pageLoads()).toBe(2);

		await page.locator("#messageInput").fill("Still works");
		await expect(page.locator("#messageInput")).toHaveText("Still works");
	});

	test(`the app offers a retry instead of loading forever while ${script} stays missing`, async ({ page }) => {
		await stubExternalTraffic(page, []);
		await seedLocalSettings(page);
		await page.clock.install();
		let isMissing = true;
		const pageLoads = countPageLoads(page);
		await serveScriptAsMissing(page, script, () => isMissing);
		await page.goto("/");

		const retry = page.getByRole("button", { name: "Try again" });
		await expect(retry, "a start that keeps failing should say so").toBeVisible();
		await page.clock.runFor(60_000);
		await expect(retry).toBeVisible();
		expect(pageLoads(), "the app should reload by itself only once").toBe(2);

		await Promise.all([page.waitForEvent("load"), retry.click()]);
		await expect(retry, "a failed retry should show the message again").toBeVisible();
		await page.clock.runFor(60_000);
		expect(pageLoads(), "a failed retry should not reload by itself").toBe(3);

		isMissing = false;
		await retry.click();
		await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
		await expect(retry).toBeHidden();
	});
}

// The failing script is added by the test, since nothing in the app loads one on demand reliably enough to intercept.
test("a script that fails to load in a running app does not reload it or lose the draft", async ({ page }) => {
	await stubExternalTraffic(page, []);
	await seedLocalSettings(page);
	await page.clock.install();
	const pageLoads = countPageLoads(page);
	await serveScriptAsMissing(page, "late.js", () => true);
	await page.goto("/");
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
	await page.locator("#messageInput").fill("An unsent draft");

	await page.evaluate(
		() =>
			new Promise((resolve) => {
				const script = document.createElement("script");
				script.type = "module";
				script.src = "/late.js";
				script.onerror = resolve;
				document.head.append(script);
			})
	);
	await page.clock.runFor(60_000);

	await expect(page.locator("#messageInput")).toHaveText("An unsent draft");
	await expect(page.locator("#startup-error")).toBeHidden();
	expect(pageLoads()).toBe(1);
});

// Ad blockers stop scripts that the host or an extension adds to the page, which the app does not need.
// One served from the app's own address looks like a missing file, so it may cost one reload when the start is slow.
for (const { name, src, allowedLoads } of [
	{ name: "another site's script", src: "https://blocked.example/beacon.js", allowedLoads: 1 },
	{ name: "a script the app can do without", src: "/optional.js", allowedLoads: 2 }
]) {
	test(`the app does not keep reloading without ${name}`, async ({ page }) => {
		await stubExternalTraffic(page, []);
		await seedLocalSettings(page);
		await page.clock.install();
		const pageLoads = countPageLoads(page);
		await page.route(
			(url) => url.href === src || url.pathname === src,
			(route) => route.abort("blockedbyclient")
		);
		await page.route(
			(url) => url.pathname === "/",
			async (route) => {
				const response = await route.fetch();
				const html = await response.text();
				await route.fulfill({
					response,
					body: html.replace("</body>", `<script type="module" src="${src}"></script></body>`)
				});
			}
		);
		const blocked = page.waitForEvent("requestfailed", (request) => request.url().endsWith(src));
		await page.goto("/");
		await blocked;
		// Longer than the pause before a reload, so one that is on its way happens before the draft.
		await page.clock.runFor(2_000);
		await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
		await page.locator("#messageInput").fill("An unsent draft");

		await page.clock.runFor(60_000);

		await expect(page.locator("#messageInput")).toHaveText("An unsent draft");
		await expect(page.locator("#startup-error")).toBeHidden();
		expect(pageLoads(), "a working app should not reload itself").toBeLessThanOrEqual(allowedLoads);
	});
}
