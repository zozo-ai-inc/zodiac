import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import type * as LocalChats from "../../../src/services/LocalChats.service";

// Type 3: changing messages in the middle of a chat, through the buttons users press. Each test compares the page with
// what is stored and with the page after a reload. Synced chats go through the same code up to saving, which
// tests/integration/services/cloud-chats.test.ts covers.

async function openApp(page: Page, replies: Array<{ text: string }>): Promise<void> {
	await stubExternalTraffic(page, replies);
	await seedLocalSettings(page);
	await page.goto("/");
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
}

async function openChat(page: Page, id: string): Promise<void> {
	await page.locator(`label[for='chat${id}']`).click();
	await expect(page.locator(".message").first()).toBeVisible();
}

/** The visible messages of a chat as they are in the database. */
const readStored = (page: Page, id: string) =>
	page.evaluate(async (chatId) => {
		const { getChat } = await window.importModule<typeof LocalChats>("/services/LocalChats.service.ts");
		const chat = await getChat(chatId);
		return (chat?.content ?? [])
			.filter((message) => !message.hidden)
			.map((message) => message.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
	}, id);

const readShown = (page: Page) =>
	page
		.locator(".message")
		.evaluateAll((elements) =>
			elements.map((element) =>
				(element.querySelector(".message-text-content") ??
					element.querySelector(".message-text"))!.textContent!.trim()
			)
		);

const messageWith = (page: Page, text: string) =>
	page.locator(".message").filter({ has: page.getByText(text, { exact: true }) });

async function seedLongChat(page: Page, turns: number): Promise<void> {
	await page.evaluate(async (count) => {
		const chatsService = await window.importModule<any>("/services/Chats.service.ts");
		await chatsService.addChatRecord({
			id: "long-chat",
			title: "Long chat",
			timestamp: Date.now(),
			content: Array.from({ length: count }, (_unused, index) => [
				window.makeMessage("user", `Question ${index}`),
				window.makeMessage("assistant", `Answer ${index}`, { personalityid: "-1" })
			]).flat()
		});
	}, turns);
}

const turns = (from: number, to: number) =>
	Array.from({ length: to - from }, (_unused, index) => [
		`Question ${from + index}`,
		`Answer ${from + index}`
	]).flat();

async function scrollUpTo(page: Page, text: string): Promise<void> {
	await expect(async () => {
		await page.locator("#scrollable-chat-container").evaluate((element) => element.scrollTo({ top: 0 }));
		await expect(messageWith(page, text)).toHaveCount(1, { timeout: 500 });
	}).toPass();
}

test("editing and regenerating after scrolling up a long chat changes only those messages", async ({ page }) => {
	await openApp(page, [{ text: "Regenerated answer" }]);
	await seedLongChat(page, 80);
	await openChat(page, "long-chat");
	await expect(page.locator(".message")).toHaveCount(50);
	await scrollUpTo(page, "Question 40");

	const edited = messageWith(page, "Question 40");
	await edited.hover();
	await edited.locator(".btn-edit").click();
	const text = page.locator(".message-text[contenteditable='true']");
	await text.fill("Edited question");
	await page.keyboard.press("Enter");
	await expect(messageWith(page, "Edited question")).toHaveCount(1);
	const afterEdit = turns(0, 80).with(80, "Edited question");
	expect(await readStored(page, "long-chat")).toEqual(afterEdit);

	const regenerated = messageWith(page, "Answer 41");
	await regenerated.hover();
	await regenerated.locator(".btn-refresh").click();
	await page.locator("#btn-dialog-ok").click();
	await expect(page.locator(".message").last()).toContainText("Regenerated answer");

	const expected = [...afterEdit.slice(0, 83), "Regenerated answer"];
	expect(await readStored(page, "long-chat")).toEqual(expected);
	const shown = await readShown(page);
	expect(shown).toEqual(expected.slice(-shown.length));

	await page.reload();
	await openChat(page, "long-chat");
	await expect(page.locator(".message").last()).toContainText("Regenerated answer");
	expect(await readShown(page)).toEqual(expected.slice(-50));
});

test("deleting and regenerating a round of an RPG group chat survives a reload", async ({ page }) => {
	const say = (text: string) => ({ text: JSON.stringify({ kind: "reply", text }) });
	await openApp(page, [say("Ada, round one"), say("Ada, round two"), say("Ada, round three"), say("Ada, again")]);
	await page.evaluate(() => localStorage.setItem("rpgGroupChatsProgressAutomatically", "true"));
	await page.reload();
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
	const chatId = await page.evaluate(async () => {
		const personalityService = await window.importModule<any>("/services/Personality.service.ts");
		const chatsService = await window.importModule<any>("/services/Chats.service.ts");
		await personalityService.add({ name: "Ada", image: "", toneExamples: [], tags: [] }, "persona-ada");
		return await chatsService.addChatRecord({
			title: "Group: Ada",
			timestamp: Date.now(),
			content: [],
			groupChat: {
				mode: "rpg",
				participantIds: ["persona-ada"],
				rpg: { turnOrder: ["user", "persona-ada"], narratorEnabled: false }
			}
		});
	});
	await page.locator(`label[for='chat${chatId}']`).click();
	await expect(page.locator("#chat-title")).toHaveText("Group: Ada");
	for (const round of ["one", "two", "three"]) {
		await page.locator("#messageInput").fill(`Me, round ${round}`);
		await page.locator("#btn-send").click();
		await expect(messageWith(page, `Ada, round ${round}`)).toHaveCount(1);
		// Locked until the round has ended, which is just after the reply shows.
		await expect(page.locator("#messageInput")).toHaveAttribute("contenteditable", "true");
	}

	const round = (index: number) => page.locator(`.round-block[data-round-index="${index}"]`);
	await round(2).getByRole("button", { name: "Delete this round" }).click();
	await page.locator("#btn-dialog-ok").click();
	await expect(round(2)).toHaveCount(0);
	const afterDelete = ["Me, round one", "Ada, round one", "Me, round three", "Ada, round three"];
	expect(await readStored(page, chatId)).toEqual(afterDelete);
	expect(await readShown(page)).toEqual(afterDelete);

	const reply = messageWith(page, "Ada, round three");
	await reply.hover();
	await reply.locator(".btn-refresh").click();
	await page.locator("#btn-dialog-ok").click();
	await expect(messageWith(page, "Ada, again")).toHaveCount(1);
	const afterRegenerate = [...afterDelete.slice(0, 3), "Ada, again"];
	expect(await readStored(page, chatId)).toEqual(afterRegenerate);

	await page.reload();
	await openChat(page, chatId);
	expect(await readShown(page)).toEqual(afterRegenerate);
});

test("an edit of a message that another tab deleted is refused, and what was typed stays", async ({
	page,
	context
}) => {
	await openApp(page, []);
	await seedLongChat(page, 2);
	await openChat(page, "long-chat");
	const edited = messageWith(page, "Question 1");
	await edited.hover();
	await edited.locator(".btn-edit").click();
	const text = page.locator(".message-text[contenteditable='true']");
	await text.fill("Typed for a while");

	const otherTab = await context.newPage();
	await openApp(otherTab, []);
	await otherTab.evaluate(async () => {
		const chatsService = await window.importModule<any>("/services/Chats.service.ts");
		const chat = await chatsService.getChatWithMessages("long-chat");
		await chatsService.changeChat("long-chat", { remove: chat.content.slice(2).map((message: any) => message.id) });
	});
	await page.keyboard.press("Enter");

	await expect(page.locator(".toast", { hasText: "Your edit was not saved" })).toBeVisible();
	await expect(text).toHaveText("Typed for a while");
	expect(await readStored(page, "long-chat")).toEqual(turns(0, 1));

	await page.getByRole("button", { name: "Show the newer version" }).click();
	await expect(text).toHaveCount(0);
	await expect.poll(() => readShown(page)).toEqual(turns(0, 1));
});
