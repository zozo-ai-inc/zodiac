import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeModelMessage, makeUserMessage } from "../../fixtures/messages";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { openFreshTestDb } from "../../helpers/db";
import { createFakeSyncBackend, FAKE_USER_ID, type FakeSyncBackend } from "../../helpers/fakeSyncBackend";
import { describeMessage } from "../../helpers/messageFacts";
import { base64Bytes, CLOUD_SYNC_SAMPLES, describeOldMessage, readCloudSyncSample } from "../../helpers/storedSamples";
import type * as CloudChats from "../../../src/services/CloudChats.service";
import type * as LibraryMove from "../../../src/services/LibraryMove.service";
import type { ChatMessage } from "../../../src/types/ChatMessage";
import { legacyMessageId } from "../../../src/utils/messageIds";
import { messageText } from "../../../src/utils/messageContent";

// Sync-implementation test: real encryption, conversion and paging code against an in-memory Supabase. What the
// database functions do, including under real concurrency, is tested in the backend's repository.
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

const CHAT = "00000000-0000-4000-8000-00000000000a";
const PASSWORD = "correct horse battery";
/** Above the size at which media moves out of the message into the encrypted bucket. */
const LARGE_IMAGE = "A".repeat(80_000);

let backend: FakeSyncBackend;

type Device = { move: typeof LibraryMove; chats: typeof CloudChats };

/** Another browser of the same user: its own memory, the same cloud. */
async function openDevice(password = PASSWORD): Promise<Device> {
	vi.resetModules();
	const account = await import("../../../src/services/CloudAccount.service");
	const { unlock } = await import("../../../src/services/CloudStorage.service");
	const move = await import("../../../src/services/LibraryMove.service");
	const chats = await import("../../../src/services/CloudChats.service");
	await account.fetchSyncPreferences();
	if (account.isOnlineSyncEnabled()) expect(await unlock(password)).toBe(true);
	return { move, chats };
}

async function openDeviceWithChat(content: ChatMessage[]): Promise<Device> {
	const device = await openDevice();
	expect(await device.move.moveToCloud(PASSWORD)).toEqual({ ok: true });
	await device.chats.createChat(makeChat({ id: CHAT, title: "Shared", content }));
	backend.state.requests = [];
	return device;
}

const loadTexts = async ({ chats }: Device) => (await chats.loadMessages(CHAT)).messages.map(messageText);
const savedRows = () =>
	backend.state.requests.filter(({ table }) => table === "save_synced_chat").flatMap(({ rows }) => rows);
const setText = (text: string) => (message: ChatMessage) => ({
	...message,
	content: [{ type: "text" as const, text }]
});

beforeAll(useCloneableFiles);
afterAll(() => {
	vi.unstubAllGlobals();
});
beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	backend = createFakeSyncBackend();
	backendRef.current = backend;
	await openFreshTestDb().then((db) => db.close());
});

describe("chats synced by released versions", () => {
	async function openSample(version: string) {
		const sample = readCloudSyncSample(version);
		for (const [table, rows] of Object.entries(sample.rows)) {
			for (const row of rows) {
				backend.rowsOf(table).push(table === "user_synced_chats" ? { ...row, message_format: 2 } : { ...row });
			}
		}
		for (const [path, base64] of Object.entries(sample.blobs)) {
			backend.state.blobs.set(path, new Blob([base64Bytes(base64)]));
		}
		return await openDevice(sample.password);
	}

	/** What the rows say, decrypted here instead of by the code under test. */
	async function readOldMessages(): Promise<any[]> {
		const crypto = await import("../../../src/services/Crypto.service");
		const rows = [...backend.rowsOf("user_synced_messages")].sort(
			(a, b) => (a.message_index as number) - (b.message_index as number)
		);
		return await Promise.all(
			rows.map(async (row) =>
				JSON.parse(
					await crypto.decrypt(
						crypto.getCachedKey()!,
						crypto.fromHex(row.encrypted_data as string),
						crypto.fromHex(row.iv as string)
					)
				)
			)
		);
	}

	it.each(CLOUD_SYNC_SAMPLES)("reads one from %s, and still does once it has been changed", async (version) => {
		const device = await openSample(version);
		const [chat] = (await device.chats.listChats())!;
		const old = await readOldMessages();

		const { messages } = await device.chats.loadMessages(chat.id);

		const facts = await Promise.all(messages.map(describeMessage));
		const expected = await Promise.all(
			old.map(async (message) => {
				// A synced attachment is JSON, so its bytes or reference are compared as they are.
				const parts = message.parts.map((part: any) => ({ ...part, attachments: [] }));
				const files = message.parts.flatMap((part: any) => part.attachments ?? []);
				const describedFiles = files.map(({ name, type, lastModified, base64 }: any) => ({
					name,
					type,
					lastModified,
					base64: typeof base64 === "string" ? base64 : JSON.stringify(base64)
				}));
				const described = await describeOldMessage({ ...message, parts });
				const inline = (values: unknown[]) =>
					values.map((value) => (typeof value === "string" ? value : JSON.stringify(value)));
				return {
					...described,
					files: describedFiles,
					images: inline(described.images),
					signatures: inline(described.signatures)
				};
			})
		);
		expect(facts).toEqual(expected);

		await device.chats.changeChat(
			chat.id,
			{ add: [makeUserMessage("A new message", { position: 1e12 })] },
			messages
		);

		const moved = (await (await openDevice()).chats.loadMessages(chat.id)).messages;
		expect(await Promise.all(moved.slice(0, -1).map(describeMessage))).toEqual(expected);
		expect(messageText(moved.at(-1)!)).toBe("A new message");
		expect(moved.map((message) => message.id).slice(0, -1)).toEqual(messages.map((message) => message.id));
		expect(await readOldMessages(), "an open tab of that version can still read the chat").toEqual(old);
	});

	it("keeps the messages of a chat from before each message had a row of its own", async () => {
		const device = await openDeviceWithChat([]);
		const crypto = await import("../../../src/services/Crypto.service");
		const content = [
			{ role: "user", parts: [{ text: "first" }] },
			{ role: "model", parts: [{ text: "second" }], personalityid: "-1" }
		];
		const id = "00000000-0000-4000-8000-00000000000c";
		const json = JSON.stringify({ id, title: "Old", timestamp: 1, content });
		const { ciphertext, iv } = await crypto.encrypt(crypto.getCachedKey()!, json);
		backend.rowsOf("user_synced_chats").push({
			user_id: FAKE_USER_ID,
			id,
			encrypted_data: crypto.toHex(ciphertext),
			iv: crypto.toHex(iv),
			deleted: false,
			message_format: 2
		});
		const read = async () => (await device.chats.loadMessages(id)).messages.map(messageText);
		expect(await read()).toEqual(["first", "second"]);

		const edit = [{ id: legacyMessageId(id, 0), change: setText("edited") }];
		await device.chats.changeChat(id, { edit, add: [makeUserMessage("third", { position: 1e12 })] }, []);

		expect(await read()).toEqual(["edited", "second", "third"]);
		await device.chats.changeChat(id, { remove: [legacyMessageId(id, 1)] }, []);
		expect(await read(), "a deleted message does not come back from the old copy").toEqual(["edited", "third"]);
	});
});

describe("saving synced messages", () => {
	it("writes only the messages that changed", async () => {
		const messages = Array.from({ length: 60 }, (_, index) => makeUserMessage(`Message ${index}`));
		const device = await openDeviceWithChat(messages);
		const page = await device.chats.loadMessages(CHAT, { limit: 10 });
		expect(page.messages.map(messageText)[0]).toBe("Message 50");
		const older = await device.chats.loadMessages(CHAT, { limit: 10, before: page.older! });
		expect(older.messages.map(messageText)).toEqual(messages.slice(40, 50).map(messageText));

		const added = makeModelMessage("Reply", { position: Date.now() });
		await device.chats.changeChat(CHAT, { add: [added] }, page.messages);
		expect(savedRows().map((row) => row.id)).toEqual([added.id]);

		backend.state.requests = [];
		const edit = [{ id: messages[55].id, change: setText("Edited") }];
		await device.chats.changeChat(CHAT, { edit, remove: [messages[56].id] }, page.messages);

		expect(savedRows().map((row) => row.id)).toEqual([messages[55].id]);
		const texts = [...messages.map(messageText), "Reply"];
		texts.splice(55, 2, "Edited");
		expect(await loadTexts(device)).toEqual(texts);
	});

	it("keeps both replies when two devices answer the same chat", async () => {
		const laptop = await openDeviceWithChat([makeUserMessage("Hello")]);
		const phone = await openDevice();
		const [onLaptop, onPhone] = await Promise.all(
			[laptop, phone].map(async ({ chats }) => (await chats.loadMessages(CHAT)).messages)
		);

		await laptop.chats.changeChat(CHAT, { add: [makeUserMessage("From the laptop", { position: 100 })] }, onLaptop);
		await phone.chats.changeChat(CHAT, { add: [makeUserMessage("From the phone", { position: 101 })] }, onPhone);

		expect(await loadTexts(laptop)).toEqual(["Hello", "From the laptop", "From the phone"]);
	});

	it("refuses to overwrite or delete a message that another device changed", async () => {
		const message = makeUserMessage("Original");
		const laptop = await openDeviceWithChat([message]);
		const phone = await openDevice();
		const stale = (await laptop.chats.loadMessages(CHAT)).messages;
		await phone.chats.changeChat(CHAT, { edit: [{ id: message.id, change: setText("From the phone") }] }, []);

		const edit = [{ id: message.id, change: setText("From the laptop") }];
		const add = [makeUserMessage("Sent along", { position: 100 })];
		await expect(laptop.chats.changeChat(CHAT, { edit, add }, stale)).rejects.toThrow(/changed on another device/);
		await expect(laptop.chats.changeChat(CHAT, { remove: [message.id] }, stale)).rejects.toThrow(
			/changed on another/
		);

		expect(await loadTexts(laptop), "nothing of a refused change is saved").toEqual(["From the phone"]);
	});

	it("applies a reply's own changes on top of what another device wrote meanwhile", async () => {
		const question = makeUserMessage("Question");
		const placeholder = makeModelMessage("", { content: [] });
		const laptop = await openDeviceWithChat([question, placeholder]);
		const phone = await openDevice();
		const stale = (await laptop.chats.loadMessages(CHAT)).messages;
		await phone.chats.changeChat(CHAT, { edit: [{ id: question.id, change: setText("Edited question") }] }, []);

		const addModel = (message: ChatMessage) => ({ ...message, originModel: "noted" });
		await laptop.chats.changeChat(
			CHAT,
			{
				edit: [
					{ id: question.id, change: addModel, onNewerVersion: true },
					{ id: placeholder.id, change: setText("Reply"), onNewerVersion: true }
				]
			},
			stale
		);

		const { messages } = await phone.chats.loadMessages(CHAT);
		expect(messages.map(messageText)).toEqual(["Edited question", "Reply"]);
		expect(messages[0].originModel).toBe("noted");
	});

	it("does not bring back a chat that another device deleted", async () => {
		const laptop = await openDeviceWithChat([makeUserMessage("Hello")]);
		const { messages } = await laptop.chats.loadMessages(CHAT);
		await (await openDevice()).chats.deleteChat(CHAT);

		const change = { add: [makeUserMessage("Too late", { position: 100 })] };
		await expect(laptop.chats.changeChat(CHAT, change, messages)).rejects.toThrow(/deleted on another device/);

		expect(await laptop.chats.listChats()).toEqual([]);
		expect(backend.rowsOf("user_synced_chat_messages")).toEqual([]);
	});

	it("keeps large media out of messages, uploads it once and deletes it with its message", async () => {
		const image = { type: "image" as const, mimeType: "image/png", data: LARGE_IMAGE };
		const message = makeModelMessage("", { content: [{ type: "text", text: "Here" }, image] });
		const device = await openDeviceWithChat([message]);
		expect(backend.state.blobs.size).toBe(1);

		const { messages } = await device.chats.loadMessages(CHAT);
		const edit = [
			{
				id: message.id,
				change: (current: ChatMessage) => ({
					...current,
					content: [{ type: "text" as const, text: "Edited" }, current.content[1]]
				})
			}
		];
		const { messages: saved } = await device.chats.changeChat(CHAT, { edit }, messages);
		expect(backend.state.blobs.size, "the stored image is reused").toBe(1);
		const complete = await device.chats.loadCompleteMessages(CHAT, { media: true });
		expect(complete[0].content).toMatchObject([{ text: "Edited" }, { data: LARGE_IMAGE }]);

		await device.chats.changeChat(CHAT, { remove: [message.id] }, saved);
		await vi.waitFor(() => expect(backend.state.blobs.size).toBe(0));
	});

	it("keeps a message's media when it was saved but the answer never arrived", async () => {
		const device = await openDeviceWithChat([]);
		const { rpc } = backend.supabase;
		backend.supabase.rpc = async (name, args) => {
			await rpc(name, args);
			return { data: null, error: { message: "TypeError: Failed to fetch", code: "" } };
		};
		const image = { type: "image" as const, mimeType: "image/png", data: LARGE_IMAGE };
		const add = [makeModelMessage("", { content: [image] })];
		await expect(device.chats.changeChat(CHAT, { add }, [])).rejects.toThrow(/Failed to fetch/);
		backend.supabase.rpc = rpc;

		const [message] = await (await openDevice()).chats.loadCompleteMessages(CHAT, { media: true });
		expect(message.content).toMatchObject([{ data: LARGE_IMAGE }]);
	});

	it("leaves nothing behind when a chat cannot be stored completely", async () => {
		const device = await openDeviceWithChat([]);
		const id = "00000000-0000-4000-8000-00000000000b";
		const content = Array.from({ length: 1500 }, (_, index) => makeUserMessage(`Message ${index}`));
		let saves = 0;
		backend.state.failRequest = ({ table }) =>
			table === "save_synced_chat" && ++saves === 2 ? { message: "network request failed" } : null;

		await expect(device.chats.createChat(makeChat({ id, content }))).rejects.toThrow(/network request failed/);

		expect(saves, "a chat this long takes two requests").toBe(2);
		expect(backend.rowsOf("user_synced_chat_messages")).toEqual([]);
		expect((await device.chats.listChats())?.map((chat) => chat.id)).toEqual([CHAT]);
	});
});

describe("uploading a chat that is already in the cloud", () => {
	const at = (time: number) => new Date(time);

	async function openChatInBothPlaces() {
		const [shared, edited, cloudOnly] = ["Shared", "Cloud version", "Only in the cloud"].map((text) =>
			makeUserMessage(text)
		);
		const device = await openDevice();
		await device.move.moveToCloud(PASSWORD);
		const chat = makeChat({ id: CHAT, title: "Cloud title", lastModified: at(2000) });
		await device.chats.createChat({ ...chat, content: [shared, edited, cloudOnly] });
		const localOnly = makeUserMessage("Only here");
		const local = {
			...chat,
			title: "Local title",
			content: [shared, setText("Local version")(edited), localOnly]
		};
		return { device, local };
	}

	it("takes the changes of the newer chat and keeps what only one of them has", async () => {
		const { device, local } = await openChatInBothPlaces();

		await device.chats.uploadChat({ ...local, lastModified: at(3000) });

		expect(await loadTexts(device)).toEqual(["Shared", "Local version", "Only in the cloud", "Only here"]);
		expect((await device.chats.getChat(CHAT))?.title).toBe("Local title");
	});

	it("only adds what is missing when the cloud's chat is newer", async () => {
		const { device, local } = await openChatInBothPlaces();

		await device.chats.uploadChat({ ...local, lastModified: at(1000) });

		expect(await loadTexts(device)).toEqual(["Shared", "Cloud version", "Only in the cloud", "Only here"]);
		expect((await device.chats.getChat(CHAT))?.title).toBe("Cloud title");
	});

	it("replaces the chat when an import overwrites it", async () => {
		const { device, local } = await openChatInBothPlaces();

		await device.chats.uploadChat({ ...local, lastModified: at(1000) }, { replace: true });

		expect(await loadTexts(device)).toEqual(["Shared", "Local version", "Only here"]);
		expect((await device.chats.getChat(CHAT))?.title).toBe("Local title");
	});
});
