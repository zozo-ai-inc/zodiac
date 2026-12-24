import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import { serveCloudStorage } from "../helpers/cloudStorage";
import type { FakeCloudBackend } from "../../helpers/fakeCloudBackend";
import type * as DbService from "../../../src/services/Db.service";

// Type 3: moving a library between this device and the cloud from the page. The cloud is faked at the network.
const PASSWORD = "correct horse battery";
const chatList = (page: Page) => page.locator("#chatHistorySection .chat-title-text");

async function waitForApp(page: Page): Promise<void> {
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
}

async function openApp(page: Page): Promise<FakeCloudBackend> {
	await stubExternalTraffic(page, []);
	const backend = await serveCloudStorage(page, () => false);
	await seedLocalSettings(page);
	await page.goto("/");
	await waitForApp(page);
	return backend;
}

async function addChat(page: Page, title: string): Promise<void> {
	await page.evaluate(async (chatTitle) => {
		const chatsService = await window.importModule<any>("/services/Chats.service.ts");
		await chatsService.addChat(chatTitle, [window.makeMessage("user", `Message in ${chatTitle}`)]);
	}, title);
}

async function openDataManagement(page: Page): Promise<void> {
	await page.evaluate(() => window.dispatchEvent(new CustomEvent("open-settings", { detail: { page: "data" } })));
	await expect(page.locator("#cloud-storage-section")).toBeVisible();
}

async function closeSettings(page: Page): Promise<void> {
	await page.locator("#btn-close-settings").click();
	await expect(page.locator("#btn-open-settings")).toHaveAttribute("aria-expanded", "false");
	await expect(page.locator("#chatHistorySection")).toBeVisible();
}

async function expectChatOpens(page: Page, title: string): Promise<void> {
	await page.locator("#chatHistorySection label", { hasText: title }).click();
	await expect(page.locator(".message")).toHaveText([new RegExp(`Message in ${title}`)]);
}

const countOnDevice = (page: Page) =>
	page.evaluate(async () => {
		const { db } = await window.importModule<typeof DbService>("/services/Db.service.ts");
		return (await db.chats.count()) + (await db.messages.count());
	});

async function moveToCloud(page: Page): Promise<void> {
	await openDataManagement(page);
	await page.locator("#btn-cloud-storage-move-to-cloud").click();
	await page.locator("#cloud-storage-password").fill(PASSWORD);
	await page.locator("#cloud-storage-password-confirm").fill(PASSWORD);
	await page.locator("#btn-cloud-storage-confirm").click();
	await expect(page.locator("#btn-cloud-storage-move-to-device")).toBeVisible();
	await closeSettings(page);
}

async function unlock(page: Page): Promise<void> {
	await page.locator("#cloud-storage-password").fill(PASSWORD);
	await page.locator("#btn-cloud-storage-confirm").click();
	await expect(page.locator("#cloud-storage-modal")).toBeHidden();
}

test("a library moves to the cloud and back from Settings, and the same chats open each time", async ({ page }) => {
	const backend = await openApp(page);
	await addChat(page, "First chat");
	await addChat(page, "Second chat");

	await moveToCloud(page);
	await expectChatOpens(page, "First chat");
	expect(await countOnDevice(page), "nothing is left on the device").toBe(0);

	await page.reload();
	await unlock(page);
	await expect(chatList(page)).toHaveText(["Second chat", "First chat"]);
	await expectChatOpens(page, "Second chat");

	await openDataManagement(page);
	await page.locator("#btn-cloud-storage-move-to-device").click();
	await page.locator("#btn-dialog-ok").click();
	await expect(page.locator("#btn-cloud-storage-move-to-cloud")).toBeVisible();
	await expect(page.locator("#cloud-storage-status-label")).toContainText("encrypted copy is still in the cloud");
	expect(backend.rowsOf("user_synced_chats"), "the encrypted copy stays until it is deleted").toHaveLength(2);

	await page.reload();
	await waitForApp(page);
	await expect(chatList(page)).toHaveText(["Second chat", "First chat"]);
	await expectChatOpens(page, "First chat");
	await expect(page.locator("#cloud-storage-modal")).toBeHidden();
});

test("a library left on this device is offered once after unlocking, and moves from Settings", async ({ page }) => {
	await openApp(page);
	await addChat(page, "In the cloud");
	await moveToCloud(page);
	// Written by a version or a tab that did not know the library had moved.
	await page.evaluate(async () => {
		const { deviceStorage } = await window.importModule<any>("/services/DeviceStorage.service.ts");
		const content = [window.makeMessage("user", "Message in Left behind")];
		await deviceStorage.createChat({ id: crypto.randomUUID(), title: "Left behind", timestamp: 1, content });
	});

	await page.reload();
	await unlock(page);
	await expect(page.locator("#dialog-message")).toContainText("library of its own: 1 chat");
	await page.locator("#btn-dialog-cancel").click();
	await expect(chatList(page)).toHaveText(["In the cloud"]);
	expect(await countOnDevice(page), "declining leaves it alone").toBe(2);

	await page.reload();
	await unlock(page);
	await expect(chatList(page)).toHaveText(["In the cloud"]);
	await openDataManagement(page);
	await expect(page.locator("#cloud-storage-left-on-device-label")).toContainText("1 chat");
	await expect(page.locator("#dialog"), "it only asks once").toBeHidden();
	await page.locator("#btn-cloud-storage-move-left").click();

	await expect(page.locator("#cloud-storage-left-on-device")).toBeHidden();
	await closeSettings(page);
	await expect(chatList(page)).toHaveText(["In the cloud", "Left behind"]);
	await expectChatOpens(page, "Left behind");
	expect(await countOnDevice(page)).toBe(0);
});

for (const key of ["Escape", "Enter"]) {
	test(`pressing ${key} when asked about the cloud data deletes and moves nothing`, async ({ page }) => {
		const backend = await openApp(page);
		await addChat(page, "Only in the cloud");
		await moveToCloud(page);
		await openDataManagement(page);

		for (const button of ["#btn-cloud-storage-delete", "#btn-cloud-storage-move-to-device"]) {
			await page.locator(button).click();
			await expect(page.locator("#btn-dialog-cancel")).toBeFocused();
			await page.keyboard.press(key);
			await expect(page.locator("#dialog")).toBeHidden();
			await expect(page.locator(button)).toBeEnabled();
		}

		expect(backend.state.purgeCount, "nothing is deleted without choosing to").toBe(0);
		expect(backend.rowsOf("user_synced_chats")).toHaveLength(1);
		expect(backend.rowsOf("user_sync_preferences")[0].sync_enabled).toBe(true);
		expect(await countOnDevice(page)).toBe(0);
	});
}

test("signing out leaves the cloud library and goes back to this device's", async ({ page }) => {
	await openApp(page);
	await addChat(page, "In the cloud");
	await moveToCloud(page);
	await expect(chatList(page)).toHaveText(["In the cloud"]);

	await page.evaluate(() => document.querySelector<HTMLButtonElement>("#btn-profile-logout")!.click());

	await expect(chatList(page), "a signed-out user must not see the account's chats").toHaveCount(0);
	await addChat(page, "Made after signing out");
	await expect(chatList(page)).toHaveText(["Made after signing out"]);
});
