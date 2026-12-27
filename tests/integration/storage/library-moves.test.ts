import Dexie from "dexie";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeUserMessage } from "../../fixtures/messages";
import { makePersona } from "../../fixtures/personas";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { openFreshTestDb, readAllChats } from "../../helpers/db";
import { createFakeCloudBackend, FAKE_USER_ID, type FakeCloudBackend } from "../../helpers/fakeCloudBackend";
import { describeMessage } from "../../helpers/messageFacts";
import { CLOUD_SAMPLES, installCloudSample, installIndexedDbSample } from "../../helpers/storedSamples";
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

async function openDevice(password = PASSWORD) {
	vi.resetModules();
	const { db } = await import("../../../src/services/Db.service");
	const account = await import("../../../src/services/CloudAccount.service");
	const cloudChats = await import("../../../src/services/CloudChats.service");
	const cloudPersonas = await import("../../../src/services/CloudPersonas.service");
	const localChats = await import("../../../src/services/LocalChats.service");
	const move = await import("../../../src/services/LibraryMove.service");
	const { cloudStorage: storage, unlock } = await import("../../../src/services/CloudStorage.service");
	await account.fetchCloudPreferences();
	if (account.isCloudStorageOn()) expect(await unlock(password)).toBe(true);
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

	it("merges a chat whose date an old import stored as text", async () => {
		const device = await openCloudDevice();
		await device.move.moveToDevice();
		await device.db.chats.update(CHAT, { lastModified: "2030-01-01T00:00:00.000Z" as any, title: "Imported" });

		expect(await device.move.turnOnAgain(PASSWORD)).toEqual({ ok: true });

		expect(await cloudTitles(device)).toEqual(["Imported"]);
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

describe("when something else changes the account during a move", () => {
	const NEW_PASSWORD = "another good password";
	const leaveChatOnDevice = (device: Device) =>
		device.localChats.putChats([chat(NEW_CHAT, "Left here", 5000, message("Only copy", 1))]);
	/** As another device would: nothing encrypted with the old key is left, or could be read again. */
	const setUpAgainElsewhere = async () => {
		const other = await openDevice();
		expect(await other.move.deleteCloudData()).toEqual({ ok: true });
		const left = await other.localChats.listChats();
		for (const { id } of left) await other.localChats.deleteChat(id);
		expect(await other.move.moveToCloud(NEW_PASSWORD)).toEqual({ ok: true });
	};

	it("keeps a library that was left on the device when the cloud has a new password", async () => {
		const device = await openCloudDevice();
		await setUpAgainElsewhere();
		await leaveChatOnDevice(device);

		const result = await device.move.moveLeftToCloud();

		expect(await deviceTitles(device), "nobody could decrypt what was uploaded with the old password").toEqual([
			"Left here"
		]);
		expect(result.ok).toBe(false);
	});

	it("keeps the device's library when the cloud gets a new password while it is turned on again", async () => {
		const device = await openCloudDevice();
		await device.move.moveToDevice();
		backend.state.failRequest = ({ table }) => {
			if (table === "save_synced_chat" || table === "user_synced_personas") {
				Object.assign(backend.rowsOf("user_sync_preferences")[0], {
					created_at: "2030-01-01T00:00:00.000Z",
					encryption_salt: "\\x01"
				});
			}
			return null;
		};

		const result = await device.move.turnOnAgain(PASSWORD);

		expect(await deviceTitles(device)).toEqual(["Original"]);
		expect(await devicePersonas(device)).toEqual(["Ada"]);
		expect(result.ok).toBe(false);
	});

	it("leaves the device alone in a tab that did not notice the library moved back", async () => {
		const otherTab = await openCloudDevice();
		const device = await openDevice();
		expect(await device.move.moveToDevice()).toEqual({ ok: true });

		await otherTab.move.countLeftOnDevice().catch(() => undefined);
		expect(await devicePersonas(device), "they are the library now, not copies of the cloud's").toEqual(["Ada"]);
		const result = await otherTab.move.moveLeftToCloud();

		expect(result.ok).toBe(false);
		expect(await deviceTitles(device)).toEqual(["Original"]);
		expect(await devicePersonas(device)).toEqual(["Ada"]);
	});

	it("does not turn the cloud off when it was turned on by another device", async () => {
		const device = await openCloudDevice();
		await device.move.moveToDevice();
		backend.rowsOf("user_sync_preferences")[0].sync_enabled = true;
		let edit: Promise<unknown> | null = null;
		backend.state.failRequest = ({ table, operation }) => {
			// The move fails at its last step, because the device's library changed.
			if (table === "user_sync_preferences" && operation === "update") {
				edit ??= Promise.resolve(device.db.chats.update(CHAT, { title: "Edited meanwhile" }));
			}
			return null;
		};

		const result = await device.move.turnOnAgain(PASSWORD);
		await edit;

		expect(result.ok).toBe(false);
		expect(await deviceTitles(device)).toEqual(["Edited meanwhile"]);
		expect(backend.rowsOf("user_sync_preferences")[0].sync_enabled).toBe(true);
	});
});

// Two tabs of one browser share this device's storage. For another device, what the move saved here is deleted again.
describe("a tab that is still open when the library moves back to a device", () => {
	const reply = message("Sent from the other tab", 3);
	const cloudMessageCount = () => backend.rowsOf("user_synced_chat_messages").length;

	it("saves its next changes on the device, where deleting the cloud data does not reach them", async () => {
		const otherTab = await openCloudDevice();
		const { messages } = await otherTab.storage.loadMessages(CHAT);
		const device = await openDevice();
		expect(await device.move.moveToDevice()).toEqual({ ok: true });

		await otherTab.storage.changeChat(CHAT, { add: [reply] }, messages);
		await otherTab.storage.savePersona(makePersona({ id: PERSONA, name: "Ada, edited", lastModified: 5000 }));
		expect(await device.move.deleteCloudData()).toEqual({ ok: true });

		expect(
			texts((await device.localChats.getChat(CHAT))!.content),
			"the message must not have been only in the cloud"
		).toEqual(["Hello", "Reply", "Sent from the other tab"]);
		expect(await devicePersonas(device)).toEqual(["Ada, edited"]);
		expect(otherTab.account.isCloudStorageOn()).toBe(false);
	});

	it("says that a change was not saved when the library is on another device", async () => {
		const otherDevice = await openCloudDevice();
		const { messages } = await otherDevice.storage.loadMessages(CHAT);
		const device = await openDevice();
		expect(await device.move.moveToDevice()).toEqual({ ok: true });
		await device.localChats.deleteAllChats();
		const before = cloudMessageCount();

		await expect(
			otherDevice.storage.changeChat(CHAT, { add: [reply] }, messages),
			"it must not look saved"
		).rejects.toThrow(/turned off/);

		expect(cloudMessageCount()).toBe(before);
	});

	it("has a message on the device that was still being uploaded when the cloud was turned off", async () => {
		const otherTab = await openCloudDevice();
		const { messages } = await otherTab.storage.loadMessages(CHAT);
		const device = await openDevice();
		const { rpc } = backend.supabase;
		let arrive = () => {};
		const isArriving = new Promise<void>((resolve) => (arrive = resolve));
		const isSending = new Promise<void>((resolve) => {
			backend.supabase.rpc = async (name, args) => {
				resolve();
				await isArriving;
				return await rpc(name, args);
			};
		});
		const change = otherTab.storage.changeChat(CHAT, { add: [reply] }, messages);
		await isSending;
		backend.state.failRequest = ({ table, operation }) => {
			if (table === "user_sync_preferences" && operation === "update") arrive();
			return null;
		};

		expect(await device.move.moveToDevice()).toEqual({ ok: true });
		await change;

		expect(texts((await device.localChats.getChat(CHAT))!.content)).toEqual([
			"Hello",
			"Reply",
			"Sent from the other tab"
		]);
	});

	it("saves nothing to an account whose cloud data was deleted", async () => {
		const otherTab = await openCloudDevice();
		const device = await openDevice();
		expect(await device.move.moveToDevice()).toEqual({ ok: true });
		expect(await device.move.deleteCloudData()).toEqual({ ok: true });

		await otherTab.storage
			.createChat(chat(NEW_CHAT, "Made in the other tab", 5000, message("New", 1)))
			.catch(() => undefined);

		expect(backend.rowsOf("user_synced_chats"), "nobody has the password any more that could read it").toEqual([]);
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
	it("keeps the copy when the cloud cannot be read any more once it is off", async () => {
		const device = await openCloudDevice();
		backend.state.plan = "grace period";

		await device.move.moveToDevice();

		expect(await deviceTitles(device), "it may be the only copy that can still be read").toEqual(["Original"]);
		expect(await devicePersonas(device)).toEqual(["Ada"]);
	});

	it("does not delete the cloud's library when nothing of it could be read", async () => {
		const device = await openCloudDevice();
		backend.state.plan = "ended";

		const result = await device.move.downloadAndDelete();

		expect(backend.state.purgeCount).toBe(0);
		expect(result).toMatchObject({ ok: false, message: expect.stringContaining("nothing was deleted") });
	});

	it.each(["moveToDevice", "downloadAndDelete"] as const)(
		"reports it when this browser is full while saving a persona (%s)",
		async (move) => {
			const device = await openCloudDevice();
			vi.spyOn(device.db.personalities, "put").mockRejectedValue(new Error("QuotaExceededError"));

			const result = await device.move[move]();

			expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^1 persona/) });
			expect(backend.state.purgeCount).toBe(0);
			expect(device.account.getCloudStatus(), "exports would stay refused").toBe("ready");
			expect(device.account.isCloudStorageOpen()).toBe(true);
			if (move === "moveToDevice") expect(await deviceTitles(device), "no unencrypted rest").toEqual([]);
		}
	);

	it.each([
		{ problem: "the connection is lost right after the cloud was turned off", isApplied: true },
		{ problem: "the answer to turning the cloud off is lost", isApplied: false }
	])("leaves the library on this device when $problem", async ({ isApplied }) => {
		const device = await openCloudDevice();
		const { messages } = await device.cloudChats.loadMessages(CHAT);
		let isOffline = false;
		let change: Promise<unknown> | null = null;
		backend.state.failRequest = ({ table, operation }) => {
			if (isOffline) return { message: "network request failed" };
			if (table !== "user_sync_preferences" || operation !== "update") return null;
			isOffline = true;
			// A reply finishes at the worst moment, so there would be something left to copy.
			const edit = [{ id: messages[1].id, change: setText("Finished meanwhile") }];
			change = device.storage.changeChat(CHAT, { edit }, messages).catch(() => undefined);
			if (isApplied) return null;
			backend.rowsOf("user_sync_preferences")[0].sync_enabled = false;
			return { message: "network request failed" };
		};

		await device.move.moveToDevice();
		await change;

		expect(backend.rowsOf("user_sync_preferences")[0].sync_enabled).toBe(false);
		expect(await deviceTitles(device), "the account says it is here, so it must be").toEqual(["Original"]);
		expect(await devicePersonas(device)).toEqual(["Ada"]);
	});

	it("leaves chats that were already on this device as they were when it fails", async () => {
		const device = await openCloudDevice();
		await device.localChats.putChats([chat(CHAT, "Here since before", 500, message("Hello from here", 1))]);
		await device.db.personalities.put(makePersona({ id: PERSONA, name: "Ada before", lastModified: 500 }));
		await device.cloudChats.createChat(chat(NEW_CHAT, "Cannot be read", 5000, message("New", 1)));
		backend.state.failRequest = ({ table, filters }) =>
			table === "user_synced_chat_messages" && filters.chat_id === NEW_CHAT
				? { message: "network request failed" }
				: null;

		expect((await device.move.moveToDevice()).ok).toBe(false);

		expect(await deviceTitles(device)).toEqual(["Here since before"]);
		expect(texts((await device.localChats.getChat(CHAT))!.content)).toEqual(["Hello from here"]);
		expect(await devicePersonas(device)).toEqual(["Ada before"]);
	});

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

// Released versions store messages by position (format 2). A chat moves to rows by id (format 3) when it is first
// changed by a version that knows those, so an account can have both.
describe.each(
	CLOUD_SAMPLES.flatMap((version) => [
		{ version, format: 2 },
		{ version, format: 3 }
	])
)("a chat uploaded by $version, in message format $format", ({ version, format }) => {
	async function openSample() {
		const { password } = installCloudSample(backend, version);
		const device = await openDevice(password);
		const [{ id, title }] = await device.cloudChats.listChats();
		if (format === 3) await device.cloudChats.changeChat(id, { details: { title } }, []);
		expect(backend.rowsOf("user_synced_chats").map((row) => row.message_format)).toEqual([format]);
		const before = await inCloud(device, id);
		expect(before.length).toBeGreaterThan(0);
		return { device, password, id, title, before, personas: await cloudPersonaNames(device) };
	}
	const inCloud = async ({ cloudChats }: Device, id: string) =>
		await Promise.all((await cloudChats.loadCompleteMessages(id, { media: true })).map(describeMessage));
	const onDevice = async ({ localChats }: Device, id: string) =>
		await Promise.all((await localChats.getChat(id))!.content.map(describeMessage));

	it("moves to the device whole, and back with what changed there", async () => {
		const { device, password, id, title, before, personas } = await openSample();

		expect(await device.move.moveToDevice()).toEqual({ ok: true });

		expect(await deviceTitles(device)).toEqual([title]);
		expect(await onDevice(device, id)).toEqual(before);
		expect(await devicePersonas(device)).toEqual(personas);
		expect(backend.rowsOf("user_synced_chats")[0].message_format, "copying does not change it").toBe(format);

		const chat = (await device.localChats.getChat(id))!;
		const edited = setText("Edited on the device")(chat.content[0]);
		const added = makeUserMessage("Added on the device", { position: 1e12 });
		const content = [edited, ...chat.content.slice(1), added];
		await device.localChats.putChats([{ ...chat, lastModified: new Date(9_000_000_000_000), content }]);
		const changed = await onDevice(device, id);
		expect(await device.move.turnOnAgain(password)).toEqual({ ok: true });

		expect(await inCloud(device, id)).toEqual(changed);
		expect(changed.slice(1, -1), "the other messages are the ones from before").toEqual(before.slice(1));
		expect(await deviceTitles(device)).toEqual([]);
	});

	it("is saved whole by the final download before the cloud copy is deleted", async () => {
		const { device, id, title, before, personas } = await openSample();
		backend.state.plan = "grace period";

		expect(await device.move.downloadAndDelete()).toEqual({ ok: true });

		expect(backend.state.purgeCount).toBe(1);
		expect(await deviceTitles(device)).toEqual([title]);
		expect(await onDevice(device, id)).toEqual(before);
		expect(await devicePersonas(device)).toEqual(personas);
	});
});
