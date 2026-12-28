import { expect, test, type Page } from "../helpers/test";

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

async function openApp(page: Page, replies: Array<{ text: string }> = []): Promise<FakeCloudBackend> {
	await stubExternalTraffic(page, replies);
	const backend = await serveCloudStorage(page, () => false);
	await seedLocalSettings(page);
	await page.goto("/");
	await waitForApp(page);
	return backend;
}

async function openTab(page: Page, backend: FakeCloudBackend): Promise<void> {
	await stubExternalTraffic(page, []);
	await serveCloudStorage(page, () => false, backend);
	await seedLocalSettings(page);
	await page.goto("/");
	await waitForApp(page);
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

		await page.reload();
		await page.locator("#btn-cloud-storage-forgot-password").click();
		await expect(page.locator("#btn-dialog-cancel")).toBeFocused();
		await page.keyboard.press(key);
		await expect(page.locator("#dialog")).toBeHidden();
		await expect(page.locator("#cloud-storage-modal"), "it asks for the password again").toBeVisible();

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

test("a tab that still asks for the password notices that the library moved back", async ({ page }) => {
	const backend = await openApp(page);
	await addChat(page, "Back on this device");
	await moveToCloud(page);
	await page.reload();
	await expect(page.locator("#cloud-storage-modal")).toBeVisible();
	// The other tab moves it back while this one waits.
	const content = [{ id: crypto.randomUUID(), position: 1, role: "user", content: [{ type: "text", text: "Hi" }] }];
	await page.evaluate(async (messages) => {
		const { deviceStorage } = await window.importModule<any>("/services/DeviceStorage.service.ts");
		const id = crypto.randomUUID();
		await deviceStorage.createChat({ id, title: "Back on this device", timestamp: 1, content: messages });
	}, content);
	backend.rowsOf("user_sync_preferences")[0].sync_enabled = false;

	await page.locator("#cloud-storage-password").fill(PASSWORD);
	await page.locator("#btn-cloud-storage-confirm").click();

	await expect(page.locator("#cloud-storage-modal"), "there is nothing to unlock any more").toBeHidden();
	await expect(page.locator("#dialog"), "it must not offer to move the library away again").toBeHidden();
	await expect(chatList(page)).toHaveText(["Back on this device"]);
	expect(await countOnDevice(page)).toBe(2);
});

/** A chat that is open here while another tab moves the library back to this device. Returns what it should show next. */
async function openChatThatMovesBack(page: Page): Promise<{ backend: FakeCloudBackend; expected: RegExp[] }> {
	// The scripted reply comes from the user's own key.
	await page.addInitScript(() => localStorage.setItem("preferPremiumEndpoint", "false"));
	const backend = await openApp(page, [{ text: "Reply after the move" }]);
	await addChat(page, "Open in two tabs");
	await moveToCloud(page);
	await expectChatOpens(page, "Open in two tabs");
	await page.evaluate(async () => {
		const { getCurrentChatId } = await window.importModule<any>("/services/Chats.service.ts");
		const { cloudStorage } = await window.importModule<any>("/services/CloudStorage.service.ts");
		const { deviceStorage } = await window.importModule<any>("/services/DeviceStorage.service.ts");
		const id = getCurrentChatId();
		const content = await cloudStorage.loadCompleteMessages(id, { media: true });
		await deviceStorage.createChat({ ...(await cloudStorage.getChat(id)), content });
	});
	backend.rowsOf("user_sync_preferences")[0].sync_enabled = false;
	return { backend, expected: [/Message in Open in two tabs/, /Written after the move/, /Reply after the move/] };
}

async function sendAfterMove(page: Page): Promise<void> {
	await page.locator("#messageInput").fill("Written after the move");
	await page.locator("#btn-send").click();
}

test("a tab that did not notice the library moved back saves the next message on this device", async ({ page }) => {
	const { backend, expected } = await openChatThatMovesBack(page);

	await sendAfterMove(page);

	await expect(page.locator(".message")).toHaveText(expected);
	const isToastShown = await page.locator(".toast", { hasText: "Cloud Storage was turned off" }).isVisible();
	await page.reload();
	await waitForApp(page);
	await page.locator("#chatHistorySection label", { hasText: "Open in two tabs" }).click();
	await expect(page.locator(".message"), "the message must not have been only in the cloud").toHaveText(expected);
	expect(backend.rowsOf("user_synced_chat_messages"), "nothing new goes to the old copy").toHaveLength(1);
	expect(isToastShown, "it says why the library changed").toBe(true);
});

test("a message is shown once when the chat is loaded again while it is being sent", async ({ page }) => {
	const { expected } = await openChatThatMovesBack(page);
	// As slow as it takes for the message to be added to the page while the chat is still being read.
	await page.evaluate(async () => {
		const { deviceStorage } = await window.importModule<any>("/services/DeviceStorage.service.ts");
		const { select } = await window.importModule<any>("/services/Personality.service.ts");
		const { loadMessages, getPersona } = deviceStorage;
		const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		deviceStorage.loadMessages = async (...args: unknown[]) => {
			await wait(900);
			return await loadMessages(...args);
		};
		deviceStorage.getPersona = async (id: string) => {
			await wait(150);
			return await getPersona(id);
		};
		select("a-persona-to-read");
	});

	await sendAfterMove(page);

	await expect(page.locator(".message")).toHaveText(expected);
});

test("after the subscription ended, moving back is the final download", async ({ page }) => {
	const backend = await openApp(page);
	await addChat(page, "Paid for");
	await moveToCloud(page);
	// It ends while the app is open and unlocked.
	backend.state.plan = "grace period";
	await page.evaluate(() =>
		window.dispatchEvent(new CustomEvent("subscription-updated", { detail: { tier: "free" } }))
	);
	await openDataManagement(page);
	await page.locator("#btn-cloud-storage-move-to-device").click();

	await expect(page.locator("#cloud-storage-modal-title")).toHaveText("Final download from Cloud Storage");
	await page.locator("#cloud-storage-password").fill(PASSWORD);
	await page.locator("#btn-cloud-storage-confirm").click();

	await expect(page.locator("#cloud-storage-modal")).toBeHidden();
	await closeSettings(page);
	await expectChatOpens(page, "Paid for");
	expect(backend.state.purgeCount).toBe(1);
});

test("onboarding says so when an unlocked library cannot be loaded", async ({ page }) => {
	const backend = await openApp(page);
	await addChat(page, "In the cloud");
	await moveToCloud(page);
	await page.addInitScript(() => localStorage.removeItem("onboardingCompleted"));
	await page.reload();
	await page.locator("#onboarding-btn-easy").click();
	await page.locator("#onboarding-btn-theme-continue").click();
	await page.locator("#onboarding-btn-continue-with-account").click();
	await page.locator("#onboarding-cloud-storage-password").fill(PASSWORD);
	backend.state.failRequest = ({ table }) => (table === "user_synced_chats" ? { message: "unavailable" } : null);

	await page.locator("#onboarding-btn-cloud-storage-continue").click();

	const status = page.locator("#onboarding-cloud-storage-status");
	await expect(status, "it must not look as if it was still unlocking").toHaveClass(/status-error/);
	await expect(status).toContainText("couldn't be loaded");
	backend.state.failRequest = () => null;
	await page.locator("#onboarding-btn-cloud-storage-continue").click();
	await expect(page.locator("#onboarding-cloud-storage-setup")).toBeHidden();
});

test("Refresh counts leftover chats again after another tab moved them", async ({ page }) => {
	const backend = await openApp(page);
	await addChat(page, "In the cloud");
	await moveToCloud(page);
	await page.evaluate(async () => {
		const { deviceStorage } = await window.importModule<any>("/services/DeviceStorage.service.ts");
		const content = [window.makeMessage("user", "Message in Left behind")];
		await deviceStorage.createChat({ id: crypto.randomUUID(), title: "Left behind", timestamp: 1, content });
	});
	await page.reload();
	await unlock(page);
	await page.locator("#btn-dialog-cancel").click();
	await openDataManagement(page);
	await expect(page.locator("#cloud-storage-left-on-device-label")).toContainText("1 chat");

	const otherPage = await page.context().newPage();
	await openTab(otherPage, backend);
	await unlock(otherPage);
	await openDataManagement(otherPage);
	await expect(otherPage.locator("#cloud-storage-left-on-device-label")).toContainText("1 chat");

	await page.locator("#btn-cloud-storage-move-left").click();
	await expect(page.locator("#cloud-storage-left-on-device")).toBeHidden();

	await otherPage.locator("#btn-cloud-storage-refresh").click();
	await expect(
		otherPage.locator("#cloud-storage-left-on-device"),
		"Refresh must notice the leftover chats were moved"
	).toBeHidden();
	await otherPage.close();
});

test("Refresh follows a library that another tab moved back to this device", async ({ page }) => {
	const backend = await openApp(page);
	await addChat(page, "Back on this device");
	await moveToCloud(page);

	const otherPage = await page.context().newPage();
	await openTab(otherPage, backend);
	await unlock(otherPage);
	await openDataManagement(otherPage);
	await expect(otherPage.locator("#cloud-storage-status-label")).toContainText("in Cloud Storage");
	await expect(otherPage.locator("#btn-cloud-storage-move-to-device")).toBeVisible();

	await openDataManagement(page);
	await page.locator("#btn-cloud-storage-move-to-device").click();
	await page.locator("#btn-dialog-ok").click();
	await expect(page.locator("#btn-cloud-storage-move-to-cloud")).toBeVisible();

	await otherPage.locator("#btn-cloud-storage-refresh").click();
	await expect(otherPage.locator("#cloud-storage-status-label")).toContainText("on this device");
	await expect(otherPage.locator("#btn-cloud-storage-move-to-device")).toBeHidden();
	await expect(otherPage.locator("#btn-cloud-storage-move-to-cloud")).toBeVisible();
	expect(
		await otherPage.evaluate(async () => {
			const { isCloudStorageOn } = await window.importModule<any>("/services/CloudAccount.service.ts");
			return isCloudStorageOn();
		}),
		"the tab uses the library on this device"
	).toBe(false);
	await expect(otherPage.locator(".toast", { hasText: "Cloud Storage was turned off" })).toBeVisible();
	await expect(chatList(otherPage)).toHaveText(["Back on this device"]);
	await otherPage.close();
});
