import { expect, test, type Locator, type Page } from "../helpers/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type * as LocalChats from "../../../src/services/LocalChats.service";

// Type 3: where a reply's actions are, and that they work from there. Fonts and widths decide it, so it needs a real
// browser. Where the library is stored makes no difference to the header.

async function openReply(page: Page, replies: Array<{ text: string }> = []): Promise<Locator> {
	await stubExternalTraffic(page, replies);
	await seedLocalSettings(page);
	await page.goto("/");
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
	await page.evaluate(async () => {
		const personalityService = await window.importModule<any>("/services/Personality.service.ts");
		const chatsService = await window.importModule<any>("/services/Chats.service.ts");
		await personalityService.add(
			{
				name: "Uncensored Zodiac",
				image: "",
				description: "Has a name of an ordinary length",
				prompt: "Reply.",
				aggressiveness: 0,
				sensuality: 0,
				independence: 50,
				nsfw: false,
				internetEnabled: false,
				roleplayEnabled: false,
				toneExamples: [],
				tags: [],
				category: "character"
			},
			"persona-zodiac"
		);
		const chat = {
			id: "chat-actions",
			title: "Actions",
			timestamp: Date.now(),
			content: [
				window.makeMessage("user", "Hello"),
				window.makeMessage("assistant", "First answer", {
					personalityid: "persona-zodiac",
					originModel: "openai/gpt-5.4"
				})
			]
		};
		await chatsService.addChatRecord(chat);
		await chatsService.loadChat(chat.id);
	});
	const reply = page.locator(".message-model");
	await expect(reply).toContainText("First answer");
	return reply;
}

const readStoredReply = (page: Page) =>
	page.evaluate(async () => {
		const { getChat } = await window.importModule<typeof LocalChats>("/services/LocalChats.service.ts");
		const part = (await getChat("chat-actions"))?.content.at(-1)?.content.find(({ type }) => type === "text");
		return part?.type === "text" ? part.text : undefined;
	});

const countLines = (name: Locator) =>
	name.evaluate((element) => {
		const range = document.createRange();
		range.selectNodeContents(element);
		return new Set(Array.from(range.getClientRects(), (line) => Math.round(line.top))).size;
	});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true });

	test("a reply's actions leave the persona's name room for one line", async ({ page }) => {
		const reply = await openReply(page);

		// Polled, because the icons are as wide as their names until the icon font has loaded.
		await expect.poll(() => countLines(reply.locator(".message-role")), "lines the name takes up").toBe(1);
		await expect(reply.locator(".message-actions > button").filter({ visible: true })).toHaveCount(1);
	});

	test("a reply can be copied, edited and regenerated from its menu", async ({ page, context }) => {
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		const reply = await openReply(page, [{ text: "Second answer" }]);
		const menuButton = reply.getByRole("button", { name: "Message actions" });
		const choose = async (name: string) => {
			await menuButton.tap();
			await page.getByRole("menuitem", { name }).tap();
			await expect(page.getByRole("menu", { name: "Message actions" })).toBeHidden();
		};

		await choose("Copy message");
		await expect(menuButton, "the copy is confirmed where the user tapped").toHaveText("check");
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("First answer");
		await expect(menuButton).toHaveText("more_vert");

		await choose("Edit message");
		await reply.locator("[contenteditable='true']").fill("Edited answer");
		await reply.getByRole("button", { name: "Save edit" }).tap();
		await expect(reply.locator(".message-text-content")).toHaveText("Edited answer");
		await expect(reply.locator("[contenteditable='true']")).toHaveCount(0);
		expect(await readStoredReply(page)).toBe("Edited answer");

		await choose("Regenerate from here");
		await page.locator("#btn-dialog-ok").tap();
		await expect(reply.locator(".message-text-content")).toHaveText("Second answer");
		await expect.poll(() => readStoredReply(page)).toBe("Second answer");
	});

	test("cancelling an edit does not bring the edit button back beside the menu", async ({ page }) => {
		const reply = await openReply(page);
		await reply.getByRole("button", { name: "Message actions" }).tap();
		await page.getByRole("menuitem", { name: "Edit message" }).tap();
		await expect(reply.locator("[contenteditable='true']")).toBeFocused();

		await page.keyboard.press("Escape");

		await expect(reply.locator(".message-text-content")).toHaveText("First answer");
		await expect(reply.locator(".message-actions > button").filter({ visible: true })).toHaveText(["more_vert"]);
	});
});

test("a reply with room to spare shows its actions beside the name", async ({ page }) => {
	const reply = await openReply(page);

	await expect(reply.locator(".message-actions > button").filter({ visible: true })).toHaveText([
		"edit",
		"content_copy",
		"refresh"
	]);
});
