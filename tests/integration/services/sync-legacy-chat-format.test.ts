import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeUserMessage } from "../../fixtures/messages";
import { openFreshTestDb } from "../../helpers/db";
import { createFakeSyncBackend, FAKE_USER_ID, type FakeSyncBackend } from "../../helpers/fakeSyncBackend";
import type * as CryptoService from "../../../src/services/Crypto.service";
import type * as SyncService from "../../../src/services/Sync.service";

// Sync-implementation test: real encryption, IndexedDB and sync code against an in-memory Supabase.
const backendRef = vi.hoisted(() => ({ current: null as FakeSyncBackend | null }));

vi.mock("../../../src/services/Supabase.service", () => ({
	get supabase() {
		return backendRef.current!.supabase;
	},
	getCurrentUser: async () => ({ id: FAKE_USER_ID }),
	getSubscriptionTier: () => "pro",
	getUserSubscription: async () => null
}));

vi.mock("../../../src/services/Toast.service", () => ({ warn: () => undefined }));

// The helpers module pulls in the settings page, which needs the full app DOM.
vi.mock("../../../src/utils/helpers", () => ({
	fileToBase64: async (file: File) => Buffer.from(await file.arrayBuffer()).toString("base64")
}));

const CHAT_ID = "00000000-0000-4000-8000-00000000000a";
const PASSWORD = "correct horse battery";
const ATTACHMENT_BASE64 = Buffer.from("attached note").toString("base64");

let backend: FakeSyncBackend;
let sync: typeof SyncService;
let crypto: typeof CryptoService;

const chatRow = () => backend.rowsOf("user_synced_chats").find((row) => row.id === CHAT_ID)!;

/**
 * Turns the synced chat into a single row that holds its messages. No commit in this repo writes that format, so this
 * is built by hand in the shape the sync code reads, not taken from a released version.
 */
async function storeChatAsSingleRow(): Promise<void> {
	const { ciphertext, iv } = await crypto.encrypt(
		crypto.getCachedKey()!,
		JSON.stringify({
			title: "Old chat",
			timestamp: 1,
			content: [
				makeUserMessage("one"),
				{
					role: "user",
					parts: [
						{
							text: "two",
							attachments: [
								{ name: "note.txt", type: "text/plain", lastModified: 1, base64: ATTACHMENT_BASE64 }
							]
						}
					]
				}
			]
		})
	);
	Object.assign(chatRow(), { encrypted_data: crypto.toHex(ciphertext), iv: crypto.toHex(iv) });
	backend.state.tables.set("user_synced_messages", []);
}

async function expectMessagesReadable(): Promise<void> {
	const messages = await sync.fetchAllSyncedChatMessages(CHAT_ID);
	expect(
		messages?.map((message) => message.parts[0].text),
		"the old row held the only copy of these messages"
	).toEqual(["one", "two"]);
	const [attachment] = Array.from(messages![1].parts[0].attachments!);
	expect([attachment.name, await attachment.text()]).toEqual(["note.txt", "attached note"]);
}

describe("re-enabling Cloud Sync with a chat stored as a single row", () => {
	beforeEach(async () => {
		vi.resetModules();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		backend = createFakeSyncBackend();
		backendRef.current = backend;

		await openFreshTestDb().then((opened) => opened.close());
		const { db } = await import("../../../src/services/Db.service");
		sync = await import("../../../src/services/Sync.service");
		crypto = await import("../../../src/services/Crypto.service");
		sync.initialize();

		await db.chats.put(makeChat({ id: CHAT_ID, title: "Old chat" }));
		await sync.setupSync(PASSWORD);
		await storeChatAsSingleRow();
		await sync.disableSync();
	});

	it("keeps the chat's messages", async () => {
		await sync.enableSync(PASSWORD, { strategy: "pull-remote" });

		await expectMessagesReadable();
	});

	it("leaves the old row alone while its messages cannot be uploaded, and converts it next time", async () => {
		const oldRow = structuredClone(chatRow());
		backend.state.failRequest = (request) =>
			request.table === "user_synced_messages" && request.operation === "upsert"
				? { message: "network request failed" }
				: null;

		await sync.enableSync(PASSWORD, { strategy: "pull-remote" });

		expect(chatRow(), "the old row still holds the only copy of the messages").toEqual(oldRow);
		expect(sync.getPendingSyncOperationCount(), "a queued retry would replace the row without its messages").toBe(
			0
		);

		backend.state.failRequest = () => null;
		await sync.pullAll();
		await expectMessagesReadable();
	});
});
