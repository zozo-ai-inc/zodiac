import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeModelMessage, makeUserMessage } from "../../fixtures/messages";
import { makePersona } from "../../fixtures/personas";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { openFreshTestDb, readAllChats } from "../../helpers/db";
import { createFakeSyncBackend, FAKE_USER_ID, type FakeSyncBackend } from "../../helpers/fakeSyncBackend";
import type * as CloudChats from "../../../src/services/CloudChats.service";
import type * as CloudPersonas from "../../../src/services/CloudPersonas.service";
import type * as LocalChats from "../../../src/services/LocalChats.service";
import type * as CloudStorage from "../../../src/services/CloudStorage.service";
import type * as LibraryMove from "../../../src/services/LibraryMove.service";
import type { ChatMessage } from "../../../src/types/ChatMessage";
import type { Db } from "../../../src/types/Db";
import type { ToastOptions } from "../../../src/types/Toast";
import { messageText } from "../../../src/utils/messageContent";

// Sync-implementation test: changes that could not be uploaded, with real encryption and IndexedDB against an in-memory
// Supabase. How the app shows them is covered by tests/e2e/messages/pending-saves.spec.ts.
const backendRef = vi.hoisted(() => ({ current: null as FakeSyncBackend | null }));
const toasts = vi.hoisted(() => [] as Array<Omit<ToastOptions, "severity">>);

vi.mock("../../../src/services/Supabase.service", () => ({
	get supabase() {
		return backendRef.current!.supabase;
	},
	getCurrentUser: async () => ({ id: FAKE_USER_ID }),
	getSubscriptionTier: () => "pro",
	getUserSubscription: async () => null
}));
vi.mock("../../../src/services/Toast.service", () => ({
	warn: (toast: Omit<ToastOptions, "severity">) => void toasts.push(toast)
}));

const CHAT = "00000000-0000-4000-8000-00000000000a";
const PERSONA = "00000000-0000-4000-8000-00000000000b";
const PASSWORD = "correct horse battery";

let backend: FakeSyncBackend;

type Device = {
	storage: typeof CloudStorage;
	move: typeof LibraryMove;
	chats: typeof CloudChats;
	personas: typeof CloudPersonas;
	localChats: typeof LocalChats;
	db: Db;
};

/** Opens the app again, or on another device: nothing is left in memory. */
async function openDevice(): Promise<Device> {
	vi.resetModules();
	const { db } = await import("../../../src/services/Db.service");
	const account = await import("../../../src/services/CloudAccount.service");
	const storage = await import("../../../src/services/CloudStorage.service");
	const move = await import("../../../src/services/LibraryMove.service");
	const chats = await import("../../../src/services/CloudChats.service");
	const personas = await import("../../../src/services/CloudPersonas.service");
	const localChats = await import("../../../src/services/LocalChats.service");
	storage.initialize();
	await account.fetchSyncPreferences();
	if (account.isOnlineSyncEnabled()) expect(await storage.unlock(PASSWORD)).toBe(true);
	return { storage, move, chats, personas, localChats, db };
}

/** A device whose cloud holds a chat with the given messages and one persona. */
async function openDeviceWithData(content: ChatMessage[]): Promise<Device> {
	const device = await openDevice();
	expect(await device.move.moveToCloud(PASSWORD)).toEqual({ ok: true });
	await device.chats.createChat(makeChat({ id: CHAT, title: "Original title", content }));
	await device.personas.savePersona(makePersona({ id: PERSONA, name: "Ada", lastModified: 1000 }));
	return device;
}

const failSaves = (message = "TypeError: Failed to fetch") => {
	backend.state.failRequest = ({ table, operation }) =>
		table === "save_synced_chat" || (table === "user_synced_personas" && operation !== "select")
			? { message }
			: null;
};
const restoreSaves = () => {
	backend.state.failRequest = () => null;
};

const keepIfFailed = { keepIfFailed: true };
const setText = (text: string) => (message: ChatMessage) => ({
	...message,
	content: [{ type: "text" as const, text }]
});
const add = (text: string, position: number) => ({ add: [makeUserMessage(text, { position })] });
const loadTexts = async ({ chats }: Device) => (await chats.loadMessages(CHAT)).messages.map(messageText);
const personaNames = async ({ personas }: Device) => {
	personas.clearCache();
	return (await personas.listPersonas()).map((persona) => persona.name);
};
const title = async ({ chats }: Device) => (await chats.getChat(CHAT))?.title;
const cloudCount = () => backend.rowsOf("user_synced_chat_messages").length;
const allUploaded = ({ storage }: Device) => vi.waitFor(() => expect(storage.getPendingChangeCount()).toBe(0));

const expectToast = (text: RegExp) =>
	vi.waitFor(() => expect(toasts.map((toast) => toast.text).join("\n")).toMatch(text));

beforeAll(useCloneableFiles);
afterAll(() => {
	vi.unstubAllGlobals();
});
beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	toasts.length = 0;
	localStorage.clear();
	backend = createFakeSyncBackend();
	backendRef.current = backend;
	await openFreshTestDb().then((db) => db.close());
});

describe("changes that could not be uploaded", () => {
	it("are still there after a reload, only encrypted on the device, and upload once that works", async () => {
		const question = makeUserMessage("Question");
		const device = await openDeviceWithData([question]);
		failSaves();
		const { messages } = await device.chats.loadMessages(CHAT);
		await device.chats
			.changeChat(CHAT, { edit: [{ id: question.id, change: setText("Edited secret") }] }, messages, keepIfFailed)
			.catch(() => undefined);
		await device.chats.changeChat(CHAT, add("New secret", 1e12), [], keepIfFailed).catch(() => undefined);
		await device.personas.savePersona(
			makePersona({ id: PERSONA, name: "Edited persona secret", lastModified: 2000 }),
			keepIfFailed
		);

		const reopened = await openDevice();

		expect(await loadTexts(reopened)).toEqual(["Edited secret", "New secret"]);
		expect(await personaNames(reopened)).toEqual(["Edited persona secret"]);
		const stored = await Promise.all(reopened.db.tables.map((table) => table.toArray()));
		expect(JSON.stringify([stored, { ...localStorage }]), "kept unencrypted").not.toContain("secret");
		expect(cloudCount(), "nothing has reached the cloud yet").toBe(1);

		restoreSaves();
		window.dispatchEvent(new Event("online"));
		await allUploaded(reopened);

		await reopened.db.table("pendingSaves").clear();
		const elsewhere = await openDevice();
		expect(await loadTexts(elsewhere)).toEqual(["Edited secret", "New secret"]);
		expect(await personaNames(elsewhere)).toEqual(["Edited persona secret"]);
	});

	it("never replace a newer message, title or persona from another device", async () => {
		const [first, second] = [makeUserMessage("First"), makeUserMessage("Second")];
		const device = await openDeviceWithData([first, second]);
		const { messages } = await device.chats.loadMessages(CHAT);
		failSaves();
		const change = {
			edit: [{ id: first.id, change: setText("Late edit") }],
			...add("Sent offline", 1e12),
			details: { title: "Late title" }
		};
		await device.chats.changeChat(CHAT, change, messages, keepIfFailed);
		await device.personas.savePersona(makePersona({ id: PERSONA, name: "Late", lastModified: 2000 }), keepIfFailed);

		// The other device has a browser of its own, so it does not see what this one has kept.
		const kept = await device.db.table("pendingSaves").toArray();
		await device.db.table("pendingSaves").clear();
		restoreSaves();
		const phone = await openDevice();
		const edit = [{ id: first.id, change: setText("Newer edit") }];
		await phone.chats.changeChat(CHAT, { edit, details: { title: "Newer title" } }, []);
		await phone.personas.savePersona(makePersona({ id: PERSONA, name: "Newer", lastModified: 3000 }));

		await device.db.table("pendingSaves").bulkAdd(kept);
		const reopened = await openDevice();
		await allUploaded(reopened);

		expect(await loadTexts(reopened), "a new message is always kept").toEqual([
			"Newer edit",
			"Second",
			"Sent offline"
		]);
		expect(await title(reopened)).toBe("Newer title");
		expect(await personaNames(reopened)).toEqual(["Newer"]);
		await expectToast(/edited here was changed on another device/);
	});

	it("do not bring back a chat that another device deleted", async () => {
		const device = await openDeviceWithData([makeUserMessage("Hello")]);
		failSaves();
		await device.chats.changeChat(CHAT, add("Sent offline", 1e12), [], keepIfFailed);
		restoreSaves();
		await (backend.supabase.rpc as any)("delete_synced_chat", { p_chat_id: CHAT });

		const reopened = await openDevice();
		await allUploaded(reopened);

		expect(await reopened.chats.listChats()).toEqual([]);
		expect(cloudCount()).toBe(0);
		await expectToast(/chat was deleted on another device/);
	});

	it("are not saved twice when only the answer to a save was lost", async () => {
		const device = await openDeviceWithData([makeUserMessage("Hello")]);
		const { rpc } = backend.supabase;
		backend.supabase.rpc = async (name, args) => {
			await rpc(name, args);
			return { data: null, error: { message: "TypeError: Failed to fetch" } };
		};
		await device.chats.changeChat(CHAT, add("Sent once", 1e12), [], keepIfFailed);
		backend.supabase.rpc = rpc;
		expect(cloudCount(), "the save did arrive").toBe(2);
		expect(device.storage.getPendingChangeCount()).toBe(1);

		const reopened = await openDevice();
		await allUploaded(reopened);

		expect(await loadTexts(reopened)).toEqual(["Hello", "Sent once"]);
		expect(cloudCount()).toBe(2);
		expect(toasts.filter((toast) => /another device/.test(toast.text))).toEqual([]);
	});

	it("wait for space when the storage is full", async () => {
		const device = await openDeviceWithData([makeUserMessage("Hello")]);
		const { quotaBytes } = backend.state;
		backend.state.quotaBytes = backend.usedBytes();
		await device.chats.changeChat(CHAT, add("Too much", 1e12), [], keepIfFailed);
		await vi.waitFor(() => expect(toasts.at(-1)?.title).toBe("Cloud sync storage is full"));
		expect(toasts.at(-1)?.text).toMatch(/kept on this device.*upload once there is space/);

		const reopened = await openDevice();
		expect(await loadTexts(reopened)).toEqual(["Hello", "Too much"]);
		expect(cloudCount()).toBe(1);

		backend.state.quotaBytes = quotaBytes;
		window.dispatchEvent(new Event("online"));
		await allUploaded(reopened);
		expect(cloudCount()).toBe(2);
	});

	it("upload in the order they were made", async () => {
		const reply = makeModelMessage("Draft", { position: 1e12 });
		const removed = makeUserMessage("Removed again", { position: 1e12 + 1 });
		const device = await openDeviceWithData([makeUserMessage("Hello")]);
		failSaves();
		const save = async (change: Parameters<typeof device.chats.changeChat>[1]) => {
			const { messages } = await device.chats.loadMessages(CHAT);
			await device.chats.changeChat(CHAT, change, messages, keepIfFailed);
		};
		await save({ add: [reply, removed], details: { title: "Second title" } });
		await save({ edit: [{ id: reply.id, change: setText("Reply") }] });
		await save({ edit: [{ id: reply.id, change: setText("Edited reply") }], remove: [removed.id] });
		await save({ details: { title: "Third title" } });
		expect(await loadTexts(device)).toEqual(["Hello", "Edited reply"]);

		// The next save goes after the ones before it.
		restoreSaves();
		await save(add("Next", 1e12 + 2));

		expect(device.storage.getPendingChangeCount()).toBe(0);
		const elsewhere = await openDevice();
		expect(await loadTexts(elsewhere)).toEqual(["Hello", "Edited reply", "Next"]);
		expect(await title(elsewhere)).toBe("Third title");
		expect(toasts.filter((toast) => /another device/.test(toast.text))).toEqual([]);
	});

	it("are part of the local copy when sync is turned off", async () => {
		const device = await openDeviceWithData([makeUserMessage("Hello")]);
		failSaves();
		const change = { ...add("Not uploaded", 1e12), details: { title: "New title" } };
		await device.chats.changeChat(CHAT, change, [], keepIfFailed);
		const persona = makePersona({ id: PERSONA, name: "Edited", lastModified: 2000 });
		await device.personas.savePersona(persona, keepIfFailed);

		expect(await device.move.moveToDevice()).toEqual({ ok: true });

		const [chat] = await readAllChats(device.localChats);
		expect([chat.title, chat.content.map(messageText)]).toEqual(["New title", ["Hello", "Not uploaded"]]);
		expect((await device.db.personalities.toArray()).map(({ name }) => name)).toEqual(["Edited"]);
		expect(await device.db.table("pendingSaves").count(), "nothing is left to upload over it later").toBe(0);
	});
});
