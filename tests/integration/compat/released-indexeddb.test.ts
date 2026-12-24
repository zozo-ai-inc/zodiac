import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type * as LocalChats from "../../../src/services/LocalChats.service";
import type { DbChat } from "../../../src/types/Chat";
import type { Db } from "../../../src/types/Db";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { readAllChats } from "../../helpers/db";
import { describeMessage } from "../../helpers/messageFacts";
import { describeOldMessage, INDEXEDDB_SAMPLES, installIndexedDbSample } from "../../helpers/storedSamples";

// Type 2: a user who comes back after any released version must find every chat as they left it.
// Not covered here: a real browser's IndexedDB and the rendered chat (tests/e2e/chats/released-data.spec.ts).
describe("databases left by released versions", () => {
	let db: Db;
	let localChats: typeof LocalChats;

	beforeAll(useCloneableFiles);
	afterEach(() => {
		vi.restoreAllMocks();
		db.close();
	});
	afterAll(() => {
		vi.unstubAllGlobals();
	});

	async function openApp(version: string) {
		const sample = await installIndexedDbSample(version);
		vi.resetModules();
		({ db } = await import("../../../src/services/Db.service"));
		localChats = await import("../../../src/services/LocalChats.service");
		return sample;
	}

	const describeChats = async (chats: any[], describe: (message: any) => Promise<unknown>) =>
		Object.fromEntries(
			await Promise.all(
				chats.map(async (chat) => [
					`${chat.title} (${chat.timestamp})`,
					{ groupChat: chat.groupChat, messages: await Promise.all(chat.content.map(describe)) }
				])
			)
		);
	const readChats = async (): Promise<DbChat[]> => {
		const chats: DbChat[] = [];
		for (const { id } of await localChats.listChats()) chats.push((await localChats.getChat(id))!);
		return chats;
	};
	const readMessageIds = async () =>
		(await db.messages.toArray()).map((message) => `${message.chatId}/${message.id}`).sort();

	it.each(INDEXEDDB_SAMPLES)("opens one from %s with every chat intact", async (version) => {
		const sample = await openApp(version);
		const expected = await describeChats(sample.tables.chats, describeOldMessage);

		expect(await describeChats(await readAllChats(localChats), describeMessage)).toEqual(expected);
		expect(await db.messages.count(), "reading every chat for an export converts nothing").toBe(0);
		expect(await describeChats(await readChats(), describeMessage), "opening them converts them").toEqual(expected);
		expect(await describeChats(await readChats(), describeMessage), "and they stay that way").toEqual(expected);
		expect(await db.messages.count()).toBe(sample.tables.chats.flatMap((chat) => chat.content).length);
	});

	it("converts each chat once when it is opened while all chats are being converted", async () => {
		const sample = await openApp("v1.8.19");
		const expected = await describeChats(sample.tables.chats, describeOldMessage);

		const [, , chats] = await Promise.all([
			localChats.convertStoredChats(),
			localChats.convertStoredChats(),
			readChats()
		]);

		expect(await describeChats(chats, describeMessage)).toEqual(expected);
		const ids = await readMessageIds();
		expect(ids).toHaveLength(sample.tables.chats.flatMap((chat) => chat.content).length);
		await localChats.convertStoredChats();
		expect(await readMessageIds()).toEqual(ids);
	});

	it("keeps a chat readable and unchanged when it cannot be converted", async () => {
		const sample = await openApp("v1.8.19");
		const expected = await describeChats(sample.tables.chats, describeOldMessage);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(db.messages, "bulkPut").mockRejectedValue(new Error("QuotaExceededError"));

		expect(await describeChats(await readChats(), describeMessage)).toEqual(expected);

		expect(await db.messages.count()).toBe(0);
		const stored = await db.chats.toArray();
		expect(await describeChats(stored, describeOldMessage), "the only copy stays where it was").toEqual(expected);
	});

	it("adds what a tab of an older version saves over a converted chat, and loses nothing", async () => {
		const sample = await openApp("v1.8.19");
		const old = sample.tables.chats.find((chat) => chat.content.length > 2 && !chat.groupChat);
		await localChats.convertStoredChats();
		await localChats.changeChat(
			old.id,
			{
				add: [
					{
						id: crypto.randomUUID(),
						position: Date.now(),
						role: "user",
						content: [{ type: "text", text: "new" }]
					}
				]
			},
			[]
		);

		// The older tab read the chat before it was converted, and writes the whole chat back.
		const added = { role: "user", parts: [{ text: "from the old tab" }] };
		const edited = { ...old.content[0], parts: [{ text: "edited in the old tab" }] };
		await db.chats.put({ ...old, content: [edited, ...old.content.slice(1), added] });
		await localChats.convertStoredChats();

		const chat = await localChats.getChat(old.id);
		const facts = await Promise.all(chat!.content.map(describeMessage));
		const original = await Promise.all(old.content.map(describeOldMessage));
		expect(facts, "every message is still there").toEqual(expect.arrayContaining(original as unknown[]));
		expect(facts.map((message) => message.text)).toEqual(
			expect.arrayContaining(["new", "from the old tab", "edited in the old tab"])
		);
		expect(facts).toHaveLength(old.content.length + 3);
	});
});
