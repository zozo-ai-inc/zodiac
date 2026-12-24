import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { describeOldMessage, INDEXEDDB_SAMPLES, installIndexedDbSample } from "../../helpers/storedSamples";

// Type 2: a user who comes back after any released version must find every chat as they left it.
// Not covered here: a real browser's IndexedDB and the rendered chat (tests/e2e/chats/released-data.spec.ts).
describe("databases left by released versions", () => {
	beforeAll(useCloneableFiles);
	afterAll(() => {
		vi.unstubAllGlobals();
	});

	it.each(INDEXEDDB_SAMPLES)("opens one from %s with every chat intact", async (version) => {
		const sample = await installIndexedDbSample(version);
		const { setupDB } = await import("../../../src/services/Db.service");
		const db = await setupDB();
		const chats = await db.chats.toArray();

		const describeChats = async (list: any[]) =>
			Object.fromEntries(
				await Promise.all(
					list.map(async (chat) => [
						`${chat.title} (${chat.timestamp})`,
						{ groupChat: chat.groupChat, messages: await Promise.all(chat.content.map(describeOldMessage)) }
					])
				)
			);
		expect(await describeChats(chats)).toEqual(await describeChats(sample.tables.chats));
		expect(new Set(chats.map((chat) => typeof chat.id))).toEqual(new Set(["string"]));
		db.close();
	});
});
