import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeModelMessage, makeUserMessage } from "../../fixtures/messages";
import { makePersona } from "../../fixtures/personas";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { openFreshTestDb } from "../../helpers/db";
import { createFakeSyncBackend, FAKE_USER_ID, type FakeSyncBackend } from "../../helpers/fakeSyncBackend";
import type { ChatMessage } from "../../../src/types/ChatMessage";
import type { LibraryStorage } from "../../../src/types/LibraryStorage";
import { messageText } from "../../../src/utils/messageContent";

// What the app may rely on wherever the library is, checked against both places: IndexedDB, and an in-memory Supabase
// with real encryption. What only one of them does is tested with cloud-chats, pending-saves and released-indexeddb.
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
const OTHER_CHAT = "00000000-0000-4000-8000-00000000000b";
const PERSONA = "00000000-0000-4000-8000-00000000000c";
const OTHER_PERSONA = "00000000-0000-4000-8000-00000000000d";

let backend: FakeSyncBackend;

async function openStorage(kind: LibraryStorage["kind"]): Promise<LibraryStorage> {
	vi.resetModules();
	if (kind === "cloud") {
		const { initialize, setupSync } = await import("../../../src/services/Sync.service");
		initialize();
		expect(await setupSync("correct horse battery")).toEqual({ ok: true });
	}
	const { getStorage } = await import("../../../src/services/Storage.service");
	expect(getStorage().kind).toBe(kind);
	return getStorage();
}

const texts = (messages: ChatMessage[]) => messages.map(messageText);
const setText = (text: string) => (message: ChatMessage) => ({
	...message,
	content: [{ type: "text" as const, text }]
});
const readTexts = async (storage: LibraryStorage) => texts((await storage.loadMessages(CHAT)).messages);

beforeAll(useCloneableFiles);
afterAll(() => {
	vi.unstubAllGlobals();
});
beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	localStorage.clear();
	backend = createFakeSyncBackend();
	backendRef.current = backend;
	await openFreshTestDb().then((db) => db.close());
});

describe.each(["local", "cloud"] as const)("a library with storage of kind %s", (kind) => {
	it("stores, changes and deletes chats and their messages", async () => {
		const storage = await openStorage(kind);
		const file = new File(["attached note"], "note.txt", { type: "text/plain", lastModified: 5 });
		const [first, second, third] = [
			makeUserMessage("First", {
				content: [
					{ type: "text", text: "First" },
					{ type: "file", name: file.name, mimeType: file.type, size: file.size, lastModified: 5, data: file }
				]
			}),
			makeModelMessage("Second"),
			makeUserMessage("Third")
		];

		const created = await storage.createChat(
			makeChat({ id: CHAT, title: "Original", timestamp: 7, content: [first, second] })
		);
		expect(texts(created)).toEqual(["First", "Second"]);
		expect(await storage.getLastPosition(CHAT)).toBe(second.position);

		const changed = await storage.changeChat(
			CHAT,
			{
				add: [third],
				edit: [{ id: second.id, change: setText("Second, edited") }],
				details: { title: "Renamed" }
			},
			created
		);
		expect(texts(changed.messages).sort()).toEqual(["Second, edited", "Third"]);
		expect(changed.details).toMatchObject({ id: CHAT, title: "Renamed", timestamp: 7, content: [] });
		await storage.changeChat(CHAT, { remove: [third.id] }, [...created, ...changed.messages]);

		expect(await storage.listChats()).toMatchObject([{ id: CHAT, title: "Renamed", timestamp: 7, content: [] }]);
		expect(await storage.getChat(CHAT)).toMatchObject({ title: "Renamed", content: [] });
		expect(await readTexts(storage)).toEqual(["First", "Second, edited"]);
		const [withFile] = await storage.loadCompleteMessages(CHAT, { media: true });
		const attachment = withFile.content.find((part) => part.type === "file")!;
		expect([attachment.name, await (attachment.data as Blob).text()]).toEqual(["note.txt", "attached note"]);

		await storage.deleteChat(CHAT);
		expect(await storage.listChats()).toEqual([]);
		expect(await storage.getChat(CHAT)).toBeUndefined();
	});

	it("stores, changes and deletes personas", async () => {
		const storage = await openStorage(kind);
		await storage.savePersona(makePersona({ id: PERSONA, name: "Ada" }), { isNew: true });
		await storage.savePersona(makePersona({ id: OTHER_PERSONA, name: "Grace" }), { isNew: true });

		await storage.savePersona(makePersona({ id: PERSONA, name: "Ada, edited" }));

		expect((await storage.listPersonas()).map(({ name }) => name).sort()).toEqual(["Ada, edited", "Grace"]);
		expect(await storage.getPersona(PERSONA)).toMatchObject({ name: "Ada, edited" });
		await storage.deletePersona(PERSONA);
		expect((await storage.listPersonas()).map(({ name }) => name)).toEqual(["Grace"]);
		expect(await storage.getPersona(PERSONA)).toBeUndefined();
	});

	it("refuses to overwrite a message that changed since, and a chat that was deleted", async () => {
		const storage = await openStorage(kind);
		const seen = await storage.createChat(makeChat({ id: CHAT, content: [makeUserMessage("As seen here")] }));
		await storage.changeChat(CHAT, { edit: [{ id: seen[0].id, change: setText("Edited elsewhere") }] }, seen);

		const edit = { edit: [{ id: seen[0].id, change: setText("Edited here") }] };
		await expect(storage.changeChat(CHAT, edit, seen)).rejects.toMatchObject({ reason: "message-changed" });
		await expect(storage.changeChat(CHAT, { remove: [seen[0].id] }, seen)).rejects.toMatchObject({
			reason: "message-changed"
		});
		expect(await readTexts(storage), "the newer version stays").toEqual(["Edited elsewhere"]);

		await storage.deleteChat(CHAT);
		await expect(storage.changeChat(CHAT, { add: [makeUserMessage("Late")] }, [])).rejects.toMatchObject({
			reason: "chat-deleted"
		});
	});

	it("imports chats, personas and settings, replacing the ones with the same ids", async () => {
		const storage = await openStorage(kind);
		await storage.createChat(makeChat({ id: CHAT, title: "Old", content: [makeUserMessage("Old message")] }));
		const chats = [
			makeChat({ id: CHAT, title: "From the file", content: [makeUserMessage("Imported")] }),
			makeChat({ id: OTHER_CHAT, title: "New", content: [] })
		];
		const personas = [makePersona({ id: PERSONA, name: "Imported" })];

		const outcome = await storage.importLibrary({ chats, personas, settings: { model: "imported-model" } });

		expect(outcome).toMatchObject({ savedSettings: true, errors: [] });
		expect([outcome.chats.length, outcome.personas.length]).toEqual([2, 1]);
		expect((await storage.listChats()).map(({ title }) => title).sort()).toEqual(["From the file", "New"]);
		expect(await readTexts(storage)).toEqual(["Imported"]);
		expect((await storage.listPersonas()).map(({ name }) => name)).toEqual(["Imported"]);
		expect(await storage.readSettings()).toMatchObject({ model: "imported-model" });
		expect(localStorage.getItem("model"), "settings also apply on this device").toBe("imported-model");
	});
});

it("reports what a cloud import could not save, and leaves out chats whose persona is missing", async () => {
	const storage = await openStorage("cloud");
	backend.state.failRequest = ({ table, rows }) =>
		table === "user_synced_personas" && rows.some((row) => row.id === PERSONA) ? { message: "refused" } : null;

	const outcome = await storage.importLibrary({
		chats: [
			makeChat({ id: CHAT, title: "With Ada", content: [makeModelMessage("Hi", { personalityid: PERSONA })] }),
			makeChat({ id: OTHER_CHAT, title: "On its own" })
		],
		personas: [makePersona({ id: PERSONA, name: "Ada" }), makePersona({ id: OTHER_PERSONA, name: "Grace" })],
		settings: {}
	});

	expect(outcome.chats.map(({ title }) => title)).toEqual(["On its own"]);
	expect(outcome.personas.map(({ name }) => name)).toEqual(["Grace"]);
	expect(outcome.errors.join(" ")).toMatch(/persona “Ada”.*“With Ada” depends on a persona/);
	expect((await storage.listChats()).map(({ title }) => title)).toEqual(["On its own"]);
});

it("shows an empty library and refuses every change while the cloud is locked", async () => {
	const storage = await openStorage("cloud");
	const [message] = await storage.createChat(makeChat({ id: CHAT, content: [makeUserMessage("Hidden")] }));
	await storage.savePersona(makePersona({ id: PERSONA }), { isNew: true });
	(await import("../../../src/services/Crypto.service")).clearCachedKey();
	const before = structuredClone([...backend.state.tables]);

	expect(await storage.listChats()).toEqual([]);
	expect(await storage.getChat(CHAT)).toBeUndefined();
	expect(await storage.listPersonas()).toEqual([]);
	expect(await storage.getPersona(PERSONA)).toBeUndefined();

	for (const change of [
		() => storage.createChat(makeChat({ id: OTHER_CHAT })),
		() => storage.changeChat(CHAT, { edit: [{ id: message.id, change: setText("Changed") }] }, [message]),
		() => storage.deleteChat(CHAT),
		() => storage.savePersona(makePersona({ id: OTHER_PERSONA }), { isNew: true }),
		() => storage.deletePersona(PERSONA)
	]) {
		await expect(change()).rejects.toThrow(/locked/);
	}
	expect([...backend.state.tables]).toEqual(before);
	expect(() => storage.assertReadyForExport()).toThrow(/unlock/i);
});
