import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";
import { serveCloudStorage } from "../helpers/cloudStorage";
import type * as LibraryMove from "../../../src/services/LibraryMove.service";

// Type 3: a message sent while Cloud Storage cannot save. The cloud is faked at the network, everything else is real.
const PASSWORD = "correct horse battery";
const CHAT = "00000000-0000-4000-8000-00000000000a";

async function openCloudChat(page: Page): Promise<void> {
	await page.locator(`label[for='chat${CHAT}']`).click();
	await expect(page.locator("#chat-title")).toHaveText("Cloud chat");
}

test("a message sent while Cloud Storage fails to save survives a reload and uploads later", async ({ page }) => {
	let isSavingBroken = false;
	await stubExternalTraffic(page, [{ text: "Kept reply" }]);
	const backend = await serveCloudStorage(page, (path) => isSavingBroken && path.endsWith("/rpc/save_synced_chat"));
	await seedLocalSettings(page);
	// The scripted reply comes from the user's own key.
	await page.addInitScript(() => localStorage.setItem("preferPremiumEndpoint", "false"));
	await page.goto("/");
	await expect(page.locator("#main-container")).toHaveAttribute("aria-busy", "false");
	await page.evaluate(
		async ({ password, id }) => {
			const chatsService = await window.importModule<any>("/services/Chats.service.ts");
			const { moveToCloud } = await window.importModule<typeof LibraryMove>("/services/LibraryMove.service.ts");
			const content = [window.makeMessage("user", "Uploaded before")];
			await chatsService.addChatRecord({ id, title: "Cloud chat", timestamp: Date.now(), content });
			const result = await moveToCloud(password);
			if (!result.ok) throw new Error(result.message);
			await chatsService.initialize();
		},
		{ password: PASSWORD, id: CHAT }
	);
	await openCloudChat(page);

	isSavingBroken = true;
	await page.locator("#messageInput").fill("Sent while saving fails");
	await page.locator("#btn-send").click();
	const messages = page.locator(".message");
	await expect(messages).toContainText(["Uploaded before", "Sent while saving fails", "Kept reply"]);
	await expect(page.locator(".toast", { hasText: "Not uploaded yet" })).toBeVisible();
	const savedCount = () => backend.rowsOf("user_synced_chat_messages").length;
	expect(savedCount()).toBe(1);

	await page.reload();
	await page.locator("#cloud-storage-password").fill(PASSWORD);
	await page.locator("#btn-cloud-storage-confirm").click();
	await openCloudChat(page);
	await expect(messages, "nothing the user saw is gone").toContainText([
		"Uploaded before",
		"Sent while saving fails",
		"Kept reply"
	]);
	expect(savedCount()).toBe(1);

	isSavingBroken = false;
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	// The persona's marker is stored with the message.
	await expect.poll(savedCount).toBe(4);
	await expect(messages).toHaveCount(3);
});
