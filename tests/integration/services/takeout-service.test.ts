import { beforeEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_STORAGE_KEYS } from "../../../src/constants/SettingsStorageKeys";
import { TAKEOUT_SETTING_KEYS } from "../../../src/constants/Takeout";
import type { Db } from "../../../src/types/Db";
import type { TakeoutDocument } from "../../../src/types/Takeout";
import { createTakeoutDocument } from "../../../src/utils/takeout";
import { makeChat } from "../../fixtures/chats";
import { makeModelMessage } from "../../fixtures/messages";
import { makePersona } from "../../fixtures/personas";
import { readStoredChat, resetIndexedDb } from "../../helpers/db";
import { createFakeStorage, type FakeStorage } from "../../helpers/fakeStorage";

// The library in use, in memory. What the real ones do is tested in tests/integration/storage/.
const library = vi.hoisted(() => ({ current: null as unknown as FakeStorage }));

const supabaseServiceMock = vi.hoisted(() => ({
	getCurrentUser: vi.fn(),
	getUserSubscription: vi.fn(),
	getSubscriptionTier: vi.fn()
}));

const accountMock = vi.hoisted(() => ({
	fetchCloudPreferences: vi.fn(),
	isCloudStorageOn: vi.fn(),
	isCloudStorageOpen: vi.fn()
}));
const reloadLibrary = vi.hoisted(() => vi.fn());

vi.mock("../../../src/services/Storage.service", () => ({ getStorage: () => library.current.storage }));
vi.mock("../../../src/services/CloudAccount.service", () => accountMock);
vi.mock("../../../src/services/Supabase.service", () => supabaseServiceMock);
vi.mock("../../../src/services/LibraryReload.service", () => ({ reloadLibrary }));

// Frozen exports from released versions, keyed by path. Never regenerate or edit them: each one is
// the exact shape an older version wrote, and every later version has to keep importing it.
const FROZEN_TAKEOUTS = import.meta.glob<string>("../../fixtures/takeout/*.json", {
	query: "?raw",
	import: "default",
	eager: true
});

function frozenTakeout(name: string): string {
	const text = FROZEN_TAKEOUTS[`../../fixtures/takeout/${name}`];
	if (!text) throw new Error(`Missing frozen takeout fixture ${name}`);
	return text;
}

describe("Takeout service source and destination routing", () => {
	beforeEach(() => {
		vi.resetModules();
		library.current = createFakeStorage();
		for (const mock of Object.values(accountMock)) mock.mockReset();
		for (const mock of Object.values(supabaseServiceMock)) mock.mockReset();
		reloadLibrary.mockReset();
		accountMock.isCloudStorageOn.mockReturnValue(false);
		accountMock.isCloudStorageOpen.mockReturnValue(false);
		supabaseServiceMock.getCurrentUser.mockResolvedValue(null);
		supabaseServiceMock.getUserSubscription.mockResolvedValue(null);
		supabaseServiceMock.getSubscriptionTier.mockReturnValue("free");
	});

	/** The real library of this browser, for what frozen files from older versions end up as. */
	async function useDevice(): Promise<Db> {
		await resetIndexedDb();
		const { db } = await import("../../../src/services/Db.service");
		library.current.storage = (await import("../../../src/services/DeviceStorage.service")).deviceStorage;
		return db;
	}

	function useCloud(): void {
		accountMock.isCloudStorageOn.mockReturnValue(true);
		accountMock.isCloudStorageOpen.mockReturnValue(true);
		supabaseServiceMock.getCurrentUser.mockResolvedValue({ id: "user-1" });
		supabaseServiceMock.getUserSubscription.mockResolvedValue({ subscription_status: "active" });
		supabaseServiceMock.getSubscriptionTier.mockReturnValue("pro");
	}

	it("preflights conflicts and imports copies whose IDs and dependencies are rewritten", async () => {
		const importedPersona = makePersona({ id: "persona-conflict", name: "Imported" });
		const importedChat = makeChat({
			id: "chat-conflict",
			content: [makeModelMessage("Hello", { personalityid: importedPersona.id })]
		});
		const document = await createTakeoutDocument({
			source: "local",
			categories: ["chats", "personas", "pins"],
			chats: [importedChat],
			personas: [importedPersona],
			settings: {
				[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS]: JSON.stringify([importedChat.id]),
				[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS]: JSON.stringify([importedPersona.id])
			}
		});
		const { storage, chats, personas } = library.current;
		chats.set(importedChat.id, makeChat({ id: importedChat.id, title: "Existing" }));
		personas.set(importedPersona.id, makePersona({ id: importedPersona.id, name: "Existing" }));
		const importLibrary = vi.spyOn(storage, "importLibrary");

		const { inspectTakeoutImport, commitTakeoutImport } = await import("../../../src/services/Takeout.service");
		const inspection = await inspectTakeoutImport(
			[new File([JSON.stringify(document)], "backup.json", { type: "application/json" })],
			"local"
		);
		expect(inspection.conflicts).toEqual({ chats: 1, personas: 1, roleplay: 0 });

		const generatedIds = ["persona-copy", "chat-copy"];
		const result = await commitTakeoutImport(inspection, "copy", {
			createId: () => generatedIds.shift()!
		});

		expect(importLibrary).toHaveBeenCalledTimes(1);
		const imported = importLibrary.mock.calls[0][0];
		expect(imported.personas).toMatchObject([{ id: "persona-copy", name: "Imported" }]);
		expect(imported.chats).toMatchObject([{ id: "chat-copy", content: [{ personalityid: "persona-copy" }] }]);
		expect(JSON.parse(imported.settings[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS])).toEqual(["persona-copy"]);
		expect(JSON.parse(imported.settings[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS])).toEqual(["chat-copy"]);
		expect(chats.get(importedChat.id)?.title, "the chat it conflicts with is left alone").toBe("Existing");
		expect(reloadLibrary, "the page shows what was imported").toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({
			destination: "local",
			imported: { chats: 1, personas: 1, settings: 2 },
			failed: { chats: 0, personas: 0, settings: 0 },
			partial: false
		});
	});

	it("exports complete chats, personas and the settings that may leave the browser", async () => {
		const { storage, chats, personas } = library.current;
		chats.set("cloud-chat", makeChat({ id: "cloud-chat", content: [makeModelMessage("Hello")] }));
		personas.set("cloud-persona", makePersona({ id: "cloud-persona" }));
		storage.readSettings = async () => ({
			[SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4",
			[SETTINGS_STORAGE_KEYS.API_KEY]: "must-not-export"
		});
		const loadCompleteMessages = vi.spyOn(storage, "loadCompleteMessages");

		const { buildTakeoutExport } = await import("../../../src/services/Takeout.service");
		const result = await buildTakeoutExport(["chats", "media", "personas", "settings"]);

		expect(result.source).toBe("cloud");
		expect(loadCompleteMessages).toHaveBeenCalledWith("cloud-chat", expect.objectContaining({ media: true }));
		expect(result.document.payload.chats?.[0].content).toMatchObject(chats.get("cloud-chat")!.content);
		expect(result.document.payload.personas?.[0].id).toBe("cloud-persona");
		expect(result.document.payload.settings).toEqual({ [SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4" });
	});

	it("rejects a cloud export when the fetched message snapshot is incomplete", async () => {
		library.current.chats.set("cloud-chat", makeChat({ id: "cloud-chat" }));
		library.current.storage.loadCompleteMessages = async () => {
			throw new Error("Not all messages could be read.");
		};

		const { buildTakeoutExport } = await import("../../../src/services/Takeout.service");
		await expect(buildTakeoutExport(["chats"])).rejects.toThrow(/complete message history/i);
	});

	it("cancels before reading or downloading data when its export signal is aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const listChats = vi.spyOn(library.current.storage, "listChats");

		const { buildTakeoutExport } = await import("../../../src/services/Takeout.service");
		await expect(buildTakeoutExport(["chats"], undefined, controller.signal)).rejects.toMatchObject({
			name: "AbortError"
		});
		expect(listChats).not.toHaveBeenCalled();
	});

	it("refuses to export while the library cannot be read completely", async () => {
		library.current.storage.assertReadyForExport = () => {
			throw new Error("Cloud Storage has pending changes.");
		};
		const listChats = vi.spyOn(library.current.storage, "listChats");

		const { buildTakeoutExport } = await import("../../../src/services/Takeout.service");
		await expect(buildTakeoutExport(["chats"])).rejects.toThrow(/pending/i);
		expect(listChats).not.toHaveBeenCalled();
	});

	it("offers Cloud Storage only to an authenticated eligible user and does not present Local while sync is enabled", async () => {
		supabaseServiceMock.getCurrentUser.mockResolvedValue({ id: "user-1" });
		supabaseServiceMock.getUserSubscription.mockResolvedValue({ subscription_status: "active" });
		supabaseServiceMock.getSubscriptionTier.mockReturnValue("pro");

		const { getTakeoutImportDestinations } = await import("../../../src/services/Takeout.service");
		await expect(getTakeoutImportDestinations()).resolves.toEqual({
			local: { available: true },
			cloud: { available: true, ready: false }
		});

		accountMock.isCloudStorageOn.mockReturnValue(true);
		accountMock.isCloudStorageOpen.mockReturnValue(true);
		await expect(getTakeoutImportDestinations()).resolves.toEqual({
			local: {
				available: false,
				reason: "Your library is in Cloud Storage. Move it back to this device to import only here."
			},
			cloud: { available: true, ready: true }
		});
	});

	it("inspects a cloud import without reading chats the file cannot conflict with", async () => {
		useCloud();
		library.current.chats.set("unrelated-chat", makeChat({ id: "unrelated-chat", content: [] }));
		const loadCompleteMessages = vi.spyOn(library.current.storage, "loadCompleteMessages");
		const file = new File([JSON.stringify({ title: "New chat", timestamp: 1, content: [] })], "chat.json");

		const { inspectTakeoutImport } = await import("../../../src/services/Takeout.service");
		const inspection = await inspectTakeoutImport([file], "cloud");

		expect(loadCompleteMessages).not.toHaveBeenCalled();
		expect(inspection.existingChats.map((chat) => chat.id)).toEqual(["unrelated-chat"]);
	});

	it("reports what an import could not save", async () => {
		useCloud();
		library.current.storage.importLibrary = async () => ({
			chats: [],
			personas: [],
			savedSettings: true,
			errors: ["Failed to import persona “Ada”."]
		});
		const document = await createTakeoutDocument({
			source: "local",
			categories: ["chats", "personas"],
			chats: [makeChat({ id: "a-chat" })],
			personas: [makePersona({ id: "a-persona" })],
			settings: {}
		});

		const { inspectTakeoutImport, commitTakeoutImport } = await import("../../../src/services/Takeout.service");
		const file = new File([JSON.stringify(document)], "backup.json", { type: "application/json" });
		const result = await commitTakeoutImport(await inspectTakeoutImport([file], "cloud"), "overwrite");

		expect(result).toMatchObject({
			imported: { chats: 0, personas: 0 },
			failed: { chats: 1, personas: 1 },
			partial: true,
			errors: ["Failed to import persona “Ada”."]
		});
	});

	it("restores a v1.8.12 takeout whose settings include the retired thinkingBudget key", async () => {
		const db = await useDevice();
		const { inspectTakeoutImport, commitTakeoutImport } = await import("../../../src/services/Takeout.service");
		const inspection = await inspectTakeoutImport(
			[
				new File(
					[frozenTakeout("v1.8.12-local-with-thinking-budget.json")],
					"zozo-chat-takeout-2026-09-09.json",
					{ type: "application/json" }
				)
			],
			"local"
		);
		const result = await commitTakeoutImport(inspection, "overwrite");

		expect(result).toMatchObject({
			imported: { chats: 1, personas: 1, settings: 2 },
			failed: { chats: 0, personas: 0, settings: 0 },
			partial: false
		});
		expect((await readStoredChat(db, "v1812-chat"))?.content.length).toBeGreaterThan(0);
		expect(await db.personalities.toCollection().primaryKeys()).toEqual(["v1812-persona"]);
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.MODEL)).toBe("gemini-2.5-flash");
		expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.ENABLE_THINKING)).toBe("true");
		expect(localStorage.getItem("thinkingBudget")).toBeNull();
	});

	it.each(Object.keys(FROZEN_TAKEOUTS))("still restores the frozen export %s", async (path) => {
		await useDevice();
		const text = FROZEN_TAKEOUTS[path];
		const manifest = (JSON.parse(text) as TakeoutDocument).manifest;
		const portableKeys = new Set<string>(Object.values(TAKEOUT_SETTING_KEYS).flat());

		const { inspectTakeoutImport, commitTakeoutImport } = await import("../../../src/services/Takeout.service");
		const inspection = await inspectTakeoutImport(
			[new File([text], "takeout.json", { type: "application/json" })],
			"local"
		);
		const result = await commitTakeoutImport(inspection, "overwrite");

		expect(result).toMatchObject({
			imported: { chats: manifest.counts.chats, personas: manifest.counts.personas },
			failed: { chats: 0, personas: 0, settings: 0 },
			partial: false
		});
		const storedKeys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!);
		expect(storedKeys.filter((key) => !portableKeys.has(key))).toEqual([]);
	});
});
