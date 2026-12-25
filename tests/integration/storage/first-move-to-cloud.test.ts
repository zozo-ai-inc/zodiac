import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeUserMessage } from "../../fixtures/messages";
import { makePersona } from "../../fixtures/personas";
import { openFreshTestDb, readAllChats } from "../../helpers/db";
import { createFakeCloudBackend, FAKE_USER_ID, type FakeCloudBackend } from "../../helpers/fakeCloudBackend";
import type * as CloudChats from "../../../src/services/CloudChats.service";
import type * as CloudPersonas from "../../../src/services/CloudPersonas.service";
import type * as LocalChats from "../../../src/services/LocalChats.service";
import type * as CloudAccount from "../../../src/services/CloudAccount.service";
import type * as LibraryMove from "../../../src/services/LibraryMove.service";
import type { Db } from "../../../src/types/Db";

// Cloud implementation test: real encryption, IndexedDB and upload code against an in-memory Supabase.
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

const FIRST_CHAT = "00000000-0000-4000-8000-00000000000a";
const SECOND_CHAT = "00000000-0000-4000-8000-00000000000b";
const PASSWORD = "correct horse battery";

let backend: FakeCloudBackend;
let db: Db;
let account: typeof CloudAccount;
let move: typeof LibraryMove;
let localChats: typeof LocalChats;
let cloudChats: typeof CloudChats;
let cloudPersonas: typeof CloudPersonas;

async function expectEverythingStillLocal(): Promise<void> {
	const chats = await readAllChats(localChats);
	expect(
		chats.map((chat) => [chat.title, chat.content.length]).sort(),
		"local chats must survive a setup that did not finish"
	).toEqual([
		["First chat", 2],
		["Second chat", 1]
	]);
	expect((await db.personalities.toArray()).map((persona) => persona.name)).toEqual(["Local persona"]);
}

function expectCloudOff(): void {
	expect(account.isCloudStorageOn(), "this session must keep using the local data").toBe(false);
	expect(
		backend.rowsOf("user_sync_preferences").some((row) => row.sync_enabled),
		"the account must not be left with Cloud Storage on"
	).toBe(false);
}

describe("Cloud Storage setup keeps local data when the upload does not finish", () => {
	beforeEach(async () => {
		vi.resetModules();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		backend = createFakeCloudBackend();
		backendRef.current = backend;

		await openFreshTestDb().then((opened) => opened.close());
		({ db } = await import("../../../src/services/Db.service"));
		account = await import("../../../src/services/CloudAccount.service");
		move = await import("../../../src/services/LibraryMove.service");

		localChats = await import("../../../src/services/LocalChats.service");
		cloudChats = await import("../../../src/services/CloudChats.service");
		cloudPersonas = await import("../../../src/services/CloudPersonas.service");
		await localChats.putChats([
			makeChat({
				id: FIRST_CHAT,
				title: "First chat",
				content: [makeUserMessage("one"), makeUserMessage("two")]
			}),
			makeChat({ id: SECOND_CHAT, title: "Second chat", content: [makeUserMessage("three")] })
		]);
		await db.personalities.put(makePersona({ id: "00000000-0000-4000-8000-00000000000c", name: "Local persona" }));
	});

	it("keeps local chats when one chat fails to upload, and a second attempt uploads everything", async () => {
		backend.state.failRequest = (request) =>
			request.table === "save_synced_chat" && request.filters.chat_id === SECOND_CHAT
				? { message: "network request failed" }
				: null;

		const failed = await move.moveToCloud(PASSWORD);

		await expectEverythingStillLocal();
		expectCloudOff();
		expect(failed).toMatchObject({ ok: false, message: expect.stringContaining("still on this device") });
		expect(backend.usedBytes(), "rows encrypted with the abandoned key must not be left behind").toBe(0);
		const { getPendingChangeCount } = await import("../../../src/services/CloudStorage.service");
		expect(getPendingChangeCount(), "an abandoned setup has nothing to retry later").toBe(0);

		backend.state.failRequest = () => null;
		expect(await move.moveToCloud(PASSWORD)).toEqual({ ok: true });

		expect(await db.chats.count()).toBe(0);
		expect((await cloudChats.listChats()).map((chat) => chat.title)).toEqual(["First chat", "Second chat"]);
		expect(await cloudChats.loadCompleteMessages(FIRST_CHAT)).toHaveLength(2);
		expect((await cloudPersonas.listPersonas()).map((persona) => persona.name)).toEqual(["Local persona"]);
	});

	it("keeps local chats when the storage quota fills up during the upload", async () => {
		// Leaves room for the image at its raw size, but not for the larger base64 text small images are uploaded as.
		await localChats.putChats([
			makeChat({
				id: SECOND_CHAT,
				title: "Second chat",
				content: [
					makeUserMessage("", {
						content: [{ type: "image", mimeType: "image/png", data: "A".repeat(53_336) }]
					})
				]
			})
		]);
		backend.state.quotaBytes = 48_000;

		const result = await move.moveToCloud(PASSWORD);

		await expectEverythingStillLocal();
		expectCloudOff();
		expect(backend.state.requests.some((request) => request.table === "save_synced_chat")).toBe(true);
		expect(result).toMatchObject({ ok: false, message: expect.stringContaining("cloud storage filled up") });
		expect(backend.usedBytes()).toBe(0);
	});

	it("uploads nothing when local data is larger than the storage quota", async () => {
		const long = makeUserMessage("x".repeat(3 * 1024 * 1024));
		await localChats.putChats([makeChat({ id: SECOND_CHAT, title: "Second chat", content: [long] })]);
		backend.state.quotaBytes = 2 * 1024 * 1024;

		const result = await move.moveToCloud(PASSWORD);

		await expectEverythingStillLocal();
		expectCloudOff();
		expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/3\.0 MB.*2\.0 MB/) });
		expect(
			backend.state.requests.filter(
				({ table, operation }) =>
					operation === "rpc" || (table.startsWith("user_synced_") && operation !== "select")
			),
			"the size is checked before anything is uploaded"
		).toEqual([]);
	});

	it.each([
		{ moment: "while other data is uploading", table: "user_synced_personas", operation: "upsert" },
		{ moment: "right before local data is deleted", table: "user_sync_preferences", operation: "update" }
	])("keeps a chat that is edited $moment", async ({ table, operation }) => {
		let edit: PromiseLike<unknown> | null = null;
		backend.state.failRequest = (request) => {
			if (!edit && request.table === table && request.operation === operation) {
				edit = db.chats.update(FIRST_CHAT, { title: "Edited title" });
			}
			return null;
		};

		const result = await move.moveToCloud(PASSWORD);
		await edit;

		expect((await db.chats.get(FIRST_CHAT))?.title, "the edit must not be deleted with the local data").toBe(
			"Edited title"
		);
		expect(await db.chats.count()).toBe(2);
		expectCloudOff();
		expect(result).toMatchObject({ ok: false, message: expect.stringContaining("changed while") });
		expect(backend.usedBytes()).toBe(0);
	});

	it("does not replace the encryption key of an account that already has one", async () => {
		await move.moveToCloud(PASSWORD);
		const preferences = structuredClone(backend.rowsOf("user_sync_preferences"));

		const result = await move.moveToCloud("another password");

		expect(
			backend.rowsOf("user_sync_preferences"),
			"a new key would make the data in the cloud unreadable"
		).toEqual(preferences);
		expect(await cloudChats.loadCompleteMessages(FIRST_CHAT)).toHaveLength(2);
		expect(result).toMatchObject({ ok: false, message: expect.stringContaining("already set up") });
	});

	it("does not purge what another device finished setting up in the meantime", async () => {
		const otherDevice = { created_at: "2026-01-01T00:00:00.000Z", sync_enabled: true, encryption_salt: "\\x01" };
		backend.state.failRequest = (request) => {
			if (request.table === "user_sync_preferences" && request.operation === "update") {
				Object.assign(backend.rowsOf("user_sync_preferences")[0], otherDevice);
			}
			return null;
		};

		const result = await move.moveToCloud(PASSWORD);

		expect(backend.state.purgeCount, "the other device's cloud copy may be the only one").toBe(0);
		expect(backend.rowsOf("user_sync_preferences")).toEqual([expect.objectContaining(otherDevice)]);
		await expectEverythingStillLocal();
		expect(account.isCloudStorageOn()).toBe(false);
		expect(result.ok).toBe(false);
	});
});
