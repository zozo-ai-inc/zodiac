import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { seedLocalSettings, stubExternalTraffic } from "../helpers/app";

// Type 3: someone who last used v1.8.19 opens this version. The database is the one that release really wrote.
const SAMPLE = JSON.parse(
	readFileSync(path.resolve(import.meta.dirname, "../../fixtures/indexeddb/v1.8.19.json"), "utf8")
);
const CHAT = "da30657d-9879-4521-ba71-010ae0cc6f8f";

/** Turns the sample's JSON stand-ins back into what IndexedDB held. It runs in the page, which has real files. */
function revive(value: any): any {
	if (Array.isArray(value)) return value.map(revive);
	if (typeof value !== "object" || value === null) return value;
	if (value.$undefined) return undefined;
	if (value.$date) return new Date(value.$date);
	if (value.$fileList) {
		const transfer = new DataTransfer();
		for (const file of value.$fileList) transfer.items.add(revive(file));
		return transfer.files;
	}
	if (value.$file) {
		const { base64, name, type, lastModified } = value.$file;
		const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
		return new File([bytes], name, { type, lastModified });
	}
	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, revive(entry)]));
}

/** Creates the release's database before the app has run, as Dexie laid it out. */
async function installReleasedDatabase(page: Page): Promise<void> {
	await page.addInitScript(`window.revive = ${revive.toString()}; var revive = window.revive;`);
	await page.route("**/seed", (route) =>
		route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" })
	);
	await page.goto("/seed");
	await page.evaluate(async (sample) => {
		await new Promise<void>((resolve, reject) => {
			// Dexie multiplies its versions by ten.
			const request = indexedDB.open("chatDB", sample.schemaVersion * 10);
			request.onerror = () => reject(request.error);
			request.onupgradeneeded = () => {
				for (const [table, schema] of Object.entries<string>(sample.stores)) {
					const [key, ...indexes] = schema.split(",").map((column) => column.trim());
					const store = request.result.createObjectStore(table, { keyPath: key });
					for (const index of indexes) store.createIndex(index, index);
					for (const row of sample.tables[table]) store.add((window as any).revive(row));
				}
			};
			request.onsuccess = () => {
				request.result.close();
				resolve();
			};
		});
	}, SAMPLE);
}

/** Rewrites a chat's row the way an open tab of v1.8.19 does, which knows nothing about message rows. */
async function saveFromOldTab(page: Page, chatId: string, text: string): Promise<void> {
	const chat = SAMPLE.tables.chats.find((candidate: { id: string }) => candidate.id === chatId);
	await page.evaluate(
		async ({ id, title, timestamp, content }) => {
			const database = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open("chatDB");
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const transaction = database.transaction("chats", "readwrite");
			transaction.objectStore("chats").put({ id, title, timestamp, content: (window as any).revive(content) });
			await new Promise((resolve) => (transaction.oncomplete = resolve));
			database.close();
		},
		{ ...chat, content: [...chat.content, { role: "user", parts: [{ text }] }] }
	);
}

const openChat = async (page: Page) => {
	await page.locator(`label[for='chat${CHAT}']`).click();
	await expect(page.locator("#chat-title")).toHaveText("Openrouter chat");
};

test("a chat from v1.8.19 opens, continues and survives a reload", async ({ page }) => {
	await stubExternalTraffic(page, [{ text: "Welcome back." }]);
	await installReleasedDatabase(page);
	await seedLocalSettings(page);
	await page.goto("/");

	await openChat(page);
	const messages = page.locator(".message");
	const oldTexts = [
		"Good evening, Ada",
		"Good evening.",
		"Look at this",
		"A blue lamp.",
		"And you, Bo?",
		"Ahoy!",
		"This one fails",
		"Error: Unable to get a response",
		"This one is stopped",
		"I was about to say"
	];
	await expect(messages).toContainText(oldTexts);
	await expect(messages.nth(2).locator(".attachment-container")).not.toHaveCount(0);

	await page.locator("#messageInput").fill("I'm back");
	await page.locator("#btn-send").click();
	await expect(messages).toContainText([...oldTexts, "I'm back", "Welcome back."]);
	await expect(page.locator(".is-loading")).toHaveCount(0);

	await page.reload();
	await openChat(page);
	await expect(messages).toContainText([...oldTexts, "I'm back", "Welcome back."]);
	await expect(messages).toHaveCount(oldTexts.length + 2);
});

test("a message an open tab of v1.8.19 adds after the update is not lost, and nothing else is either", async ({
	page
}) => {
	await stubExternalTraffic(page, [{ text: "Reply from the new version." }]);
	await installReleasedDatabase(page);
	await seedLocalSettings(page);
	await page.goto("/");
	await openChat(page);
	await page.locator("#messageInput").fill("Sent from the new version");
	await page.locator("#btn-send").click();
	await expect(page.locator(".message").last()).toContainText("Reply from the new version.");

	await saveFromOldTab(page, CHAT, "Sent from the old tab");
	await page.reload();
	await openChat(page);

	const messages = page.locator(".message");
	for (const text of [
		"Good evening, Ada",
		"I was about to say",
		"Sent from the new version",
		"Reply from the new version.",
		"Sent from the old tab"
	]) {
		await expect(messages.filter({ hasText: text })).toHaveCount(1);
	}
	await expect(messages).toHaveCount(13);
});
