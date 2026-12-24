import Dexie from "dexie";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeUserMessage } from "../../fixtures/messages";
import { makePersona } from "../../fixtures/personas";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { openFreshTestDb, readAllChats } from "../../helpers/db";
import { createFakeCloudBackend, FAKE_USER_ID, type FakeCloudBackend } from "../../helpers/fakeCloudBackend";
import { describeMessage } from "../../helpers/messageFacts";
import { installIndexedDbSample } from "../../helpers/storedSamples";
import type { DbChat } from "../../../src/types/Chat";
import type { ChatMessage } from "../../../src/types/ChatMessage";
import { messageText } from "../../../src/utils/messageContent";

// Moving a library between this device and the cloud, with real encryption and IndexedDB against an in-memory Supabase.
const backendRef = vi.hoisted(() => ({ current: null as FakeCloudBackend | null }));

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
const NEW_CHAT = "00000000-0000-4000-8000-00000000000b";
const PERSONA = "00000000-0000-4000-8000-00000000000c";
const PASSWORD = "correct horse battery";

let backend: FakeCloudBackend;

async function openDevice() {
	vi.resetModules();
	const { db } = await import("../../../src/services/Db.service");
	const account = await import("../../../src/services/CloudAccount.service");
	const cloudChats = await import("../../../src/services/CloudChats.service");
	const cloudPersonas = await import("../../../src/services/CloudPersonas.service");
	const localChats = await import("../../../src/services/LocalChats.service");
	const move = await import("../../../src/services/LibraryMove.service");
	const { cloudStorage: storage, unlock } = await import("../../../src/services/CloudStorage.service");
	await account.fetchCloudPreferences();
	if (account.isCloudStorageOn()) expect(await unlock(PASSWORD)).toBe(true);
	return { db, account, storage, cloudChats, cloudPersonas, localChats, move };
}
type Device = Awaited<ReturnType<typeof openDevice>>;

const texts = (messages: ChatMessage[]) => messages.map(messageText);
const chat = (id: string, title: string, lastModified: number, ...content: ChatMessage[]): DbChat =>
	makeChat({ id, title, lastModified: new Date(lastModified), content });
const message = (text: string, position: number) =>
	makeUserMessage(text, { position, id: `00000000-0000-4000-8000-${String(position).padStart(12, "0")}` });
const setText = (text: string) => (current: ChatMessage) => ({
	...current,
	content: [{ type: "text" as const, text }]
});

const deviceTitles = async ({ localChats }: Device) => (await localChats.listChats()).map(({ title }) => title).sort();
const devicePersonas = async ({ db }: Device) => (await db.personalities.toArray()).map(({ name }) => name).sort();
const cloudTitles = async ({ cloudChats }: Device) => (await cloudChats.listChats()).map(({ title }) => title).sort();

const cloudPersonaNames = async ({ cloudPersonas }: Device) => {
	cloudPersonas.clearCache();
	return (await cloudPersonas.listPersonas()).map(({ name }) => name).sort();
};

/** A device whose library, one chat and one persona, has moved to the cloud. */
async function openCloudDevice(): Promise<Device> {
	const device = await openDevice();
	await device.localChats.putChats([chat(CHAT, "Original", 1000, message("Hello", 1), message("Reply", 2))]);
	await device.db.personalities.put(makePersona({ id: PERSONA, name: "Ada", lastModified: 1000 }));
	expect(await device.move.moveToCloud(PASSWORD)).toEqual({ ok: true });
	return device;
}

beforeAll(useCloneableFiles);
afterAll(() => {
	vi.unstubAllGlobals();
});
beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	localStorage.clear();
	backend = createFakeCloudBackend();
	backendRef.current = backend;
	await openFreshTestDb().then((db) => db.close());
});

describe("turning Cloud Storage on again", () => {
	it("keeps chats made and personas edited while it was off", async () => {
		const device = await openCloudDevice();
		expect(await device.move.moveToDevice()).toEqual({ ok: true });
		await device.localChats.putChats([chat(NEW_CHAT, "Made while off", 5000, message("New", 1))]);
		await device.db.personalities.update(PERSONA, { name: "Ada, edited", lastModified: 5000 });

		expect(await device.move.turnOnAgain(PASSWORD)).toEqual({ ok: true });

		expect(await cloudTitles(device), "a chat made while it was off must not disappear").toEqual([
			"Made while off",
			"Original"
		]);
		expect(await cloudPersonaNames(device)).toEqual(["Ada, edited"]);
		expect(await deviceTitles(device), "the cloud is the only home of the library").toEqual([]);
		expect(await devicePersonas(device)).toEqual([]);
	});

	it("leaves everything on the device and the cloud off when it fails halfway", async () => {
		const device = await openCloudDevice();
		await device.move.moveToDevice();
		await device.localChats.putChats([chat(NEW_CHAT, "Made while off", 5000, message("New", 1))]);
		backend.state.failRequest = ({ table, filters }) =>
			table === "save_synced_chat" && filters.chat_id === NEW_CHAT ? { message: "network request failed" } : null;

		const result = await device.move.turnOnAgain(PASSWORD);

		expect(result).toMatchObject({ ok: false, message: expect.stringContaining("still on this device") });
		expect(await deviceTitles(device)).toEqual(["Made while off", "Original"]);
		expect(await devicePersonas(device)).toEqual(["Ada"]);
		expect(device.account.isCloudStorageOn()).toBe(false);
		expect(backend.rowsOf("user_sync_preferences")[0].sync_enabled, "other devices must not switch either").toBe(
			false
		);

		backend.state.failRequest = () => null;
		expect(await device.move.turnOnAgain("wrong password")).toMatchObject({ ok: false });
		expect(await device.move.turnOnAgain(PASSWORD)).toEqual({ ok: true });
		expect(await cloudTitles(device)).toEqual(["Made while off", "Original"]);
	});
});

describe("a library that is still on the device while Cloud Storage is on", () => {
	const seedLeftovers = async (device: Device) => {
		await device.localChats.putChats([
			chat(CHAT, "Edited on this device", 9_000_000_000_000, message("Hello, edited here", 1)),
			chat(NEW_CHAT, "Only on this device", 5000, message("New", 1))
		]);
		await device.db.personalities.put(
			makePersona({ id: PERSONA, name: "Ada, edited here", lastModified: 9_000_000_000_000 })
		);
	};

	it("is not deleted when the cloud data is", async () => {
		const device = await openCloudDevice();
		await seedLeftovers(device);

		expect(await device.move.deleteCloudData()).toEqual({ ok: true });

		expect(await deviceTitles(device)).toEqual(["Edited on this device", "Only on this device"]);
		expect(await devicePersonas(device)).toEqual(["Ada, edited here"]);
	});

	it("is merged with the cloud's when that moves back, not overwritten", async () => {
		const device = await openCloudDevice();
		await seedLeftovers(device);

		expect(await device.move.moveToDevice()).toEqual({ ok: true });

		expect(await deviceTitles(device)).toEqual(["Edited on this device", "Only on this device"]);
		expect(texts((await device.localChats.getChat(CHAT))!.content)).toEqual(["Hello, edited here", "Reply"]);
		expect(await devicePersonas(device)).toEqual(["Ada, edited here"]);
	});
});

describe("a device that kept the library of v1.8.19", () => {
	/** Cloud Storage was turned on from another device, so this one never moved its own library. */
	async function openWithOldLibrary() {
		await openCloudDevice().then(({ db }) => db.close());
		const { tables } = await installIndexedDbSample("v1.8.19");
		const old = new Dexie("chatDB");
		await old.open();
		// That version also copied the cloud's personas here, unencrypted.
		await old.table("personalities").add(makePersona({ id: PERSONA, name: "Ada", lastModified: 1000 }));
		old.close();
		return { device: await openDevice(), chats: tables.chats, personas: tables.personalities };
	}

	it("counts only what the cloud does not have, and leaves it alone until it is moved", async () => {
		const { device, chats, personas } = await openWithOldLibrary();

		expect(await device.move.countLeftOnDevice()).toEqual({ chats: chats.length, personas: personas.length });

		expect(await cloudTitles(device), "nothing moves by itself").toEqual(["Original"]);
		expect(await device.localChats.listChats()).toHaveLength(chats.length);
		expect(
			await device.db.personalities.get(PERSONA),
			"the cloud's persona is not kept here unencrypted"
		).toBeUndefined();
	});

	it("moves all of it to the cloud", async () => {
		const { device, chats, personas } = await openWithOldLibrary();
		const before = await readAllChats(device.localChats);

		expect(await device.move.moveLeftToCloud()).toEqual({ ok: true });

		expect(await cloudTitles(device)).toEqual(["Original", ...chats.map(({ title }) => title)].sort());
		for (const { id, content } of before) {
			const moved = await device.cloudChats.loadCompleteMessages(id, { media: true });
			expect(await Promise.all(moved.map(describeMessage))).toEqual(
				await Promise.all(content.map(describeMessage))
			);
		}
		expect(await cloudPersonaNames(device)).toEqual(["Ada", ...personas.map(({ name }) => name)].sort());
		expect(await device.move.countLeftOnDevice()).toEqual({ chats: 0, personas: 0 });
	});

	it("keeps all of it when it cannot be moved", async () => {
		const { device, chats } = await openWithOldLibrary();
		backend.state.quotaBytes = backend.usedBytes() + 100;

		const result = await device.move.moveLeftToCloud();

		expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/filled up.*Nothing was deleted/) });
		expect(await device.localChats.listChats()).toHaveLength(chats.length);
		expect(device.account.isCloudStorageOpen()).toBe(true);
	});
});

describe("moving back to this device", () => {
	it("is refused before anything is copied when this browser clearly has no room", async () => {
		const device = await openCloudDevice();
		const estimate = async () => ({ quota: 100, usage: 50 });
		Object.defineProperty(navigator, "storage", { configurable: true, value: { estimate } });
		onTestFinished(() => void Reflect.deleteProperty(navigator, "storage"));

		const result = await device.move.moveToDevice();

		expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/can only store about 50 B more/) });
		expect(device.account.isCloudStorageOpen()).toBe(true);
		expect(await deviceTitles(device)).toEqual([]);
	});

	it("includes a chat that changed while it was being copied", async () => {
		const device = await openCloudDevice();
		const { messages } = await device.cloudChats.loadMessages(CHAT);
		let change: Promise<unknown> | null = null;
		backend.state.failRequest = (request) => {
			// Personas are read after the chats, so by now the chat has been copied.
			if (request.table === "user_synced_personas" && !change) {
				change = device.storage.changeChat(
					CHAT,
					{ edit: [{ id: messages[1].id, change: setText("Reply, finished meanwhile") }] },
					messages
				);
			}
			return null;
		};

		expect(await device.move.moveToDevice()).toEqual({ ok: true });
		await change;

		expect(texts((await device.localChats.getChat(CHAT))!.content)).toEqual(["Hello", "Reply, finished meanwhile"]);
	});
});
