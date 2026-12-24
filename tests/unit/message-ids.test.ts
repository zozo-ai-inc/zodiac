import { afterEach, describe, expect, it, vi } from "vitest";

import { byPosition, legacyMessageId, positionAfter, positionBetween } from "../../src/utils/messageIds";

describe("message ids", () => {
	// The backend's tests/synced-chat-messages.test.ts holds the same pairs: both sides must arrive at the same ids.
	it.each([
		["5d6c4b8e-31a0-4a52-8d55-0c8f3a4f1c11", 0, "dc371a7e-ce7c-3f7c-b7d5-64bdfe3ba50b"],
		["5d6c4b8e-31a0-4a52-8d55-0c8f3a4f1c11", 1, "cffb92fa-77a9-3941-9484-3d8a00faa17c"],
		["00000000-0000-4000-8000-000000000000", 1234, "3f4c36a7-0bc4-3abd-b080-160773dce1ea"]
	])("gives message %s/%i the id the database gives it", (chatId, index, id) => {
		expect(legacyMessageId(chatId, index)).toBe(id);
		expect(legacyMessageId(chatId.toUpperCase(), index)).toBe(id);
	});

	it("gives different messages different ids, also in chats whose id is not a UUID", () => {
		const chats = ["chat-1", "chat-2", "", "5d6c4b8e-31a0-4a52-8d55-0c8f3a4f1c11"];
		const ids = chats.flatMap((chat) => [0, 1, 10].map((index) => legacyMessageId(chat, index)));
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe("message positions", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("puts new messages after old ones, by the time they were sent", () => {
		vi.useFakeTimers({ now: 1_800_000_000_000 });
		expect(positionAfter(undefined)).toBe(1_800_000_000_000);
		expect(positionAfter(4999)).toBe(1_800_000_000_000);
		vi.advanceTimersByTime(5000);
		expect(positionAfter(1_800_000_000_000)).toBe(1_800_000_005_000);
	});

	it("never puts a reply above what it replies to when the clock is slow or two arrive at once", () => {
		vi.useFakeTimers({ now: 1_000_000_000_000 });
		const fromFastClock = 1_800_000_000_000.5;
		const reply = positionAfter(fromFastClock);
		expect(reply).toBeGreaterThan(fromFastClock);
		expect(positionAfter(reply)).toBeGreaterThan(reply);
	});

	it("fits a message between two neighbours or before the first", () => {
		for (const [before, after] of [
			[0, 1],
			[4, 1_800_000_000_000],
			[1_800_000_000_000, 1_800_000_000_001],
			[undefined, 0]
		] as const) {
			const position = positionBetween(before, after);
			expect(position).toBeLessThan(after);
			if (before !== undefined) expect(position).toBeGreaterThan(before);
		}
	});

	it("orders ties the same way everywhere", () => {
		const messages = [
			{ id: "b", position: 2 },
			{ id: "c", position: 1 },
			{ id: "a", position: 2 }
		];
		expect(messages.sort(byPosition).map((message) => message.id)).toEqual(["c", "a", "b"]);
	});
});
