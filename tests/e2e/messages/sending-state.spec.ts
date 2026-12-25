import { expect, test, type Page, type Request } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type * as LocalChats from "../../../src/services/LocalChats.service";
import type * as PersonalityService from "../../../src/services/Personality.service";
import type * as StorageService from "../../../src/services/Storage.service";

// Type 3: what a message is sent with, and where its reply shows, while the page is changing. Where the library is kept
// makes no difference to either, so there is no Cloud Storage version.

/** Answers every model request with `text` once `release` is called, and gives the requests made so far. */
async function holdReplies(page: Page, text: string): Promise<{ requests: Request[]; release: () => void }> {
	const requests: Request[] = [];
	let release = () => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	await page.route("https://openrouter.ai/api/v1/chat/completions", async (route) => {
		requests.push(route.request());
		await released;
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			headers: { "access-control-allow-origin": "*" },
			body: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: text } }] })
		});
	});
	return { requests, release };
}

async function openAppWithChats(page: Page, titles: string[]): Promise<void> {
	await seedLocalSettings(page);
	await page.goto("/");
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
	await page.evaluate(async (names) => {
		const chatsService = await window.importModule<any>("/services/Chats.service.ts");
		for (const title of names) {
			const content = [window.makeMessage("user", `Hello from ${title}`)];
			await chatsService.addChatRecord({ id: title, title, timestamp: Date.now(), content });
		}
	}, titles);
}

const row = (page: Page, title: string) => page.locator(`label[for='chat${title}']`);

test("a message sent while the persona list reloads goes to the selected persona, with web search", async ({
	page
}) => {
	await stubExternalTraffic(page, []);
	const replies = await holdReplies(page, "Hello from Picked");
	replies.release();
	let finishReload = () => {};
	let lookup = Promise.resolve();
	await page.route("**/rest/v1/personas?*", async (route) => {
		await lookup;
		await route.fulfill({ json: [], headers: { "access-control-allow-origin": "*" } });
	});
	await openAppWithChats(page, ["Alpha"]);
	await page.evaluate(async () => {
		const { getStorage } = await window.importModule<typeof StorageService>("/services/Storage.service.ts");
		const personalityService = await window.importModule<typeof PersonalityService>(
			"/services/Personality.service.ts"
		);
		await getStorage().savePersona({
			...personalityService.getDefault(),
			id: "picked",
			name: "Picked",
			dateAdded: 1,
			lastModified: 1,
			// The list waits for the marketplace to say whether this one is up to date.
			syncedFrom: "marketplace-picked"
		});
		await personalityService.reloadFromDb();
	});
	await row(page, "Alpha").click();
	await expect(page.locator(".message")).toHaveCount(1);
	await page.locator(".navbar-tab").nth(1).click();
	const card = page.locator("#personality-picked");
	await card.locator(".personality-title").click();
	await expect(page.locator("#messageInput")).toHaveAttribute("placeholder", "Send a message to Picked");
	await page.locator("#btn-internet").click();

	// Pinning a persona sorts the list again.
	lookup = new Promise((resolve) => (finishReload = resolve));
	await card.hover();
	await card.locator(".btn-pin-card").click();
	await expect(card, "the list should be reloading").toHaveCount(0);
	await page.locator("#messageInput").fill("Who are you?");
	await page.locator("#btn-send").click();

	const reply = page.locator(".message", { hasText: "Hello from Picked" });
	await expect(reply.locator(".message-role"), "the selected persona should answer").toHaveText("Picked");
	expect(replies.requests).toHaveLength(1);
	expect(replies.requests[0].postDataJSON().plugins).toEqual([{ id: "web" }]);
	const personaId = await page.evaluate(async () => {
		const { getChat } = await window.importModule<typeof LocalChats>("/services/LocalChats.service.ts");
		return (await getChat("Alpha"))?.content.at(-1)?.personalityid;
	});
	expect(personaId).toBe("picked");

	finishReload();
	await expect(card.locator("input")).toBeChecked();
});

test("a running reply shows on its own chat only, also after switching away and back", async ({ page }) => {
	await stubExternalTraffic(page, []);
	const replies = await holdReplies(page, "The reply for Alpha");
	await openAppWithChats(page, ["Alpha", "Beta"]);
	const spinner = (title: string) => row(page, title).locator(".chat-generation-indicator");
	const sendButton = page.locator("#btn-send");

	await row(page, "Alpha").click();
	await expect(page.locator(".message")).toHaveCount(1);
	await page.locator("#messageInput").fill("Take your time");
	await sendButton.click();
	await expect(spinner("Alpha")).toBeVisible();
	await expect(sendButton).toHaveText("stop");

	await row(page, "Beta").click();
	await expect(page.locator(".message")).toHaveText(/Hello from Beta/);
	await expect(sendButton, "the open chat has no reply to stop").toHaveText("send");
	await expect(spinner("Alpha")).toBeVisible();
	await expect(spinner("Beta")).toBeHidden();

	await row(page, "Alpha").click();
	await expect(page.locator(".message").first()).toContainText("Hello from Alpha");
	await expect(sendButton).toHaveText("stop");

	replies.release();
	await expect(page.locator(".message").last()).toContainText("The reply for Alpha");
	await expect(spinner("Alpha")).toBeHidden();
	await expect(sendButton).toHaveText("send");
});
