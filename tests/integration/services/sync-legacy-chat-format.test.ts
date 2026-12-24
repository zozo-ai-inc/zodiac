import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeUserMessage } from "../../fixtures/messages";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { openFreshTestDb } from "../../helpers/db";
import { createFakeSyncBackend, FAKE_USER_ID, type FakeSyncBackend } from "../../helpers/fakeSyncBackend";
import { messageFiles, messageText } from "../../../src/utils/messageContent";
import type * as CloudChats from "../../../src/services/CloudChats.service";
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

const CHAT_ID = "00000000-0000-4000-8000-00000000000a";
const PASSWORD = "correct horse battery";
const ATTACHMENT_BASE64 = Buffer.from("attached note").toString("base64");

let backend: FakeSyncBackend;
let sync: typeof SyncService;
let cloudChats: typeof CloudChats;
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
				{ role: "user", parts: [{ text: "one" }] },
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
	Object.assign(chatRow(), { encrypted_data: crypto.toHex(ciphertext), iv: crypto.toHex(iv), message_format: 2 });
	backend.state.tables.set("user_synced_chat_messages", []);
}

async function expectMessagesReadable(texts = ["one", "two"]): Promise<void> {
	const { messages } = await cloudChats.loadMessages(CHAT_ID);
	expect(messages.map(messageText), "the old row held the only copy of these messages").toEqual(texts);
	const [attachment] = messageFiles(messages[1]);
	expect([attachment.name, await (attachment.data as Blob).text()]).toEqual(["note.txt", "attached note"]);
}

describe("Cloud Sync with a chat stored as a single row", () => {
	beforeAll(useCloneableFiles);
	afterAll(() => {
		vi.unstubAllGlobals();
	});
	beforeEach(async () => {
		vi.resetModules();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		backend = createFakeSyncBackend();
		backendRef.current = backend;

		await openFreshTestDb().then((opened) => opened.close());
		const localChats = await import("../../../src/services/LocalChats.service");
		cloudChats = await import("../../../src/services/CloudChats.service");
		sync = await import("../../../src/services/Sync.service");
		crypto = await import("../../../src/services/Crypto.service");
		sync.initialize();

		await localChats.putChats([makeChat({ id: CHAT_ID, title: "Old chat" })]);
		await sync.setupSync(PASSWORD);
		await storeChatAsSingleRow();
		await sync.disableSync();
	});

	it("keeps the chat's messages when sync is re-enabled", async () => {
		await sync.enableSync(PASSWORD, { strategy: "pull-remote" });

		await expectMessagesReadable();
	});

	it("replaces the old row only once its messages are saved", async () => {
		await sync.enableSync(PASSWORD, { strategy: "pull-remote" });
		const oldRow = structuredClone(chatRow());
		const details = (await cloudChats.getChat(CHAT_ID))!;
		const change = { add: [makeUserMessage("three", { position: 1e12 })] };
		backend.state.failRequest = (request) =>
			request.table === "save_synced_chat" ? { message: "network request failed" } : null;

		await cloudChats.changeChat(CHAT_ID, change, [], details).catch(() => undefined);

		expect(chatRow(), "the old row still holds the only copy of the messages").toEqual(oldRow);

		backend.state.failRequest = () => null;
		await cloudChats.changeChat(CHAT_ID, change, [], { ...details, title: "Renamed" });
		await expectMessagesReadable(["one", "two", "three"]);
		expect((await cloudChats.getChat(CHAT_ID))?.title).toBe("Renamed");
	});
});
