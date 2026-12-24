import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makeUserMessage } from "../../fixtures/messages";
import { makePersona } from "../../fixtures/personas";
import { openFreshTestDb, readAllChats } from "../../helpers/db";
import { createFakeCloudBackend, FAKE_USER_ID, type FakeCloudBackend } from "../../helpers/fakeCloudBackend";
import type * as LocalChats from "../../../src/services/LocalChats.service";
import type * as CloudAccount from "../../../src/services/CloudAccount.service";
import type * as LibraryMove from "../../../src/services/LibraryMove.service";
import type { Db } from "../../../src/types/Db";

// Cloud implementation test: real encryption, IndexedDB and download code against an in-memory Supabase.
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
/** Above the size at which media moves out of the message into the encrypted bucket. */
const LARGE_IMAGE = "A".repeat(80_000);

let backend: FakeCloudBackend;
let db: Db;
let account: typeof CloudAccount;
let move: typeof LibraryMove;
let localChats: typeof LocalChats;

function corrupt(table: string, matches: (row: Record<string, unknown>) => boolean): void {
	const row = backend.rowsOf(table).find(matches)!;
	row.encrypted_data = `\\x${"00".repeat(40)}`;
}

describe("downloading the library and deleting it from the cloud", () => {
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
		await localChats.putChats([
			makeChat({
				id: FIRST_CHAT,
				title: "First chat",
				content: [makeUserMessage("one"), makeUserMessage("two")]
			}),
			makeChat({
				id: SECOND_CHAT,
				title: "Second chat",
				content: [
					makeUserMessage("", { content: [{ type: "image", mimeType: "image/png", data: LARGE_IMAGE }] })
				]
			})
		]);
		await db.personalities.put(makePersona({ id: "00000000-0000-4000-8000-00000000000c", name: "Cloud persona" }));
		await move.moveToCloud("correct horse battery");
		expect(await db.chats.count(), "the cloud holds the only copy").toBe(0);
		expect(backend.state.blobs.size).toBe(1);
		(await import("../../../src/services/BlobStore.service")).clearCache();
	});

	it.each<{ problem: string; unsaved: RegExp; cause: () => void }>([
		{
			problem: "the chat list cannot be read",
			unsaved: /^Your chats/,
			cause: () => {
				backend.state.failRequest = (request) =>
					request.table === "user_synced_chats" ? { message: "network request failed" } : null;
			}
		},
		{
			problem: "a chat cannot be decrypted",
			unsaved: /^1 chat /,
			cause: () => corrupt("user_synced_chats", (row) => row.id === FIRST_CHAT)
		},
		{
			problem: "the messages of a chat cannot be downloaded",
			unsaved: /^1 chat \(“First chat”\)/,
			cause: () => {
				backend.state.failRequest = (request) =>
					request.table === "user_synced_chat_messages" && request.filters.chat_id === FIRST_CHAT
						? { message: "network request failed" }
						: null;
			}
		},
		{
			problem: "a single message cannot be decrypted",
			unsaved: /^1 chat \(“First chat”\)/,
			cause: () => corrupt("user_synced_chat_messages", (row) => row.chat_id === FIRST_CHAT)
		},
		{
			problem: "an image cannot be downloaded",
			unsaved: /^1 chat \(“Second chat”\)/,
			cause: () => {
				backend.state.failDownload = true;
			}
		},
		{
			problem: "a persona cannot be decrypted",
			unsaved: /^1 persona /,
			cause: () => corrupt("user_synced_personas", () => true)
		}
	])("keeps the cloud copy when $problem", async ({ cause, unsaved }) => {
		cause();
		const cloudBytes = backend.usedBytes();

		const result = await move.downloadAndDelete();

		expect(backend.usedBytes(), "the only complete copy must stay in the cloud").toBe(cloudBytes);
		expect(backend.state.purgeCount).toBe(0);
		expect(account.isCloudStorageOpen(), "Cloud Storage stays on, so the data can still be reached").toBe(true);
		expect(result).toMatchObject({ ok: false, message: expect.stringMatching(unsaved) });
	});

	it("deletes the cloud copy once everything is saved on this device", async () => {
		expect(await move.downloadAndDelete()).toEqual({ ok: true });

		const chats = await readAllChats(localChats);
		chats.sort((a, b) => a.title.localeCompare(b.title));
		expect(chats.map((chat) => [chat.title, chat.content.length])).toEqual([
			["First chat", 2],
			["Second chat", 1]
		]);
		expect(chats[1].content[0].content).toMatchObject([{ type: "image", data: LARGE_IMAGE }]);
		expect((await db.personalities.toArray()).map((persona) => persona.name)).toEqual(["Cloud persona"]);
		expect(backend.usedBytes()).toBe(0);
		expect(account.isCloudStorageOn()).toBe(false);
	});

	it("stays in the cloud when moving back cannot save a complete copy, and leaves no part of one here", async () => {
		backend.state.failRequest = (request) =>
			request.table === "user_synced_chat_messages" ? { message: "network request failed" } : null;

		const result = await move.moveToDevice();

		expect(backend.rowsOf("user_sync_preferences")[0].sync_enabled, "turning it off would hide the data").toBe(
			true
		);
		expect(account.isCloudStorageOpen()).toBe(true);
		expect(result).toMatchObject({ ok: false, message: expect.stringContaining("Cloud Storage is still on") });
		expect([await db.chats.count(), await db.personalities.count()], "it would be there unencrypted").toEqual([
			0, 0
		]);
	});
});
