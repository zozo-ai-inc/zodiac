import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ChatMessage } from "../../src/types/ChatMessage";
import { convertLegacyChatContent, convertLegacyMessage } from "../../src/utils/legacyMessage";
import { messageFromJson, messageToJson } from "../../src/utils/messageJson";
import { useCloneableFiles } from "../helpers/cloneableFiles";
import { describeMessage } from "../helpers/messageFacts";
import { base64Bytes, describeOldMessage, INDEXEDDB_SAMPLES, readIndexedDbSample } from "../helpers/storedSamples";

const ref = (blobId: string) => ({ __blob: true as const, blobId, mimeType: "image/png", size: 60_000, iv: "00" });
const convert = (message: unknown) => convertLegacyMessage(message, "id", 0);

describe("messages stored by released versions", () => {
	beforeAll(useCloneableFiles);
	afterAll(() => {
		vi.unstubAllGlobals();
	});

	it.each(INDEXEDDB_SAMPLES)("keep everything a user could see of them (%s)", async (version) => {
		const chats: any[] = readIndexedDbSample(version).tables.chats;
		expect(chats.length).toBeGreaterThan(1);
		for (const chat of chats) {
			const converted = convertLegacyChatContent(String(chat.id), chat.content);
			expect(await Promise.all(converted.map(describeMessage))).toEqual(
				await Promise.all(chat.content.map(describeOldMessage))
			);
			expect(converted.map((message) => message.position)).toEqual([...chat.content.keys()]);
			expect(new Set(converted.map((message) => message.id)).size).toBe(converted.length);
			const leftovers = converted.flatMap((message) => Object.keys(message.unknown ?? {}));
			expect(
				leftovers.filter((field) => field !== "unshownReasoning"),
				"every field is understood"
			).toEqual([]);
		}
	});

	it.each(INDEXEDDB_SAMPLES)("survive the JSON form used for syncing and takeouts (%s)", async (version) => {
		for (const chat of readIndexedDbSample(version).tables.chats) {
			for (const message of convertLegacyChatContent(String(chat.id), chat.content)) {
				const json = JSON.parse(JSON.stringify(await messageToJson(message)));
				const restored = messageFromJson(json, message.id, message.position);
				expect(await describeMessage(restored)).toEqual(await describeMessage(message));
			}
		}
	});

	it("keeps structured reasoning, and reasoning saved in two places once", () => {
		const detail = { type: "reasoning.text", format: "anthropic-claude-v1", signature: "claude" };
		const thought = { text: "Hm.", thought: true, reasoningDetail: detail };
		const structured = [{ type: "reasoning", text: "Hm.", detail }];
		expect(convert({ role: "model", thinking: "Hm.", parts: [thought] }).content).toEqual(structured);
		expect(
			convert({ role: "model", parts: [thought] }),
			"thoughts the user was never shown stay hidden"
		).toMatchObject({
			content: [],
			unknown: { unshownReasoning: structured }
		});
		expect(convert({ role: "model", thinking: "Hm. Well.", parts: [thought] }).content).toEqual([
			{ type: "reasoning", text: "Hm. Well." }
		]);
		expect(convert({ role: "model", thinking: "Other.", parts: [thought] }).content).toEqual([
			{ type: "reasoning", text: "Other." },
			...structured
		]);
	});

	it("reads references to cloud media in memory and in synced rows as the same message", () => {
		const placeholder = Object.assign(new File([], "a.png", { type: "image/png", lastModified: 5 }), {
			_blobRef: ref("file")
		});
		const inMemory = {
			role: "model",
			parts: [{ text: "Hi", _thoughtSignatureRef: ref("text"), attachments: [placeholder] }],
			generatedImages: [
				{ mimeType: "image/png", base64: "", _blobRef: ref("image"), _thoughtSignatureRef: ref("signature") }
			]
		};
		const inRow = {
			role: "model",
			parts: [
				{
					text: "Hi",
					thoughtSignature: ref("text"),
					attachments: [{ name: "a.png", type: "image/png", lastModified: 5, size: 0, base64: ref("file") }]
				}
			],
			generatedImages: [{ mimeType: "image/png", base64: ref("image"), thoughtSignature: ref("signature") }]
		};
		const expected: ChatMessage["content"] = [
			{ type: "text", text: "Hi", signature: ref("text") },
			{ type: "file", name: "a.png", mimeType: "image/png", lastModified: 5, size: 60_000, data: ref("file") },
			{ type: "image", mimeType: "image/png", data: ref("image"), signature: ref("signature") }
		];
		expect(convert(inMemory).content).toEqual(expected);
		expect(convert(inRow).content).toEqual(expected);
	});

	it("keeps messages it cannot make sense of instead of failing or dropping them", () => {
		const broken: unknown[] = [
			null,
			undefined,
			"text",
			42,
			[],
			{},
			{ role: "model" },
			{ role: "model", parts: "text" },
			{ role: "user", parts: [null, 7, { text: { nested: true } }, { inlineData: null, attachments: 3 }] },
			{ role: "user", parts: [{ attachments: { 0: {}, 1: null, 2: { base64: "%%%" } } }] },
			{ role: "model", parts: [], generatedImages: [null, {}, { base64: 5 }], thinking: {}, debugInfo: "x" }
		];
		const converted = convertLegacyChatContent("chat", broken);
		expect(converted).toHaveLength(broken.length);
		expect(converted.every((message) => message.id && Array.isArray(message.content))).toBe(true);
		expect(converted[2]).toMatchObject({ hidden: true, unknown: "text" });
		expect(converted[7].unknown).toEqual({ parts: ["text"] });

		expect(convert({ role: "user", parts: [{ text: "Hi" }], reactions: ["👍"] })).toMatchObject({
			content: [{ type: "text", text: "Hi" }],
			unknown: { reactions: ["👍"] }
		});
	});

	it("tells an importer which media a file never contained", () => {
		const onLostMedia = vi.fn();
		const { content } = convertLegacyMessage(
			{
				role: "user",
				parts: [
					{
						text: "Look",
						attachments: { 0: {}, 1: { name: "a.txt", mimeType: "text/plain", base64: btoa("a") } }
					}
				],
				generatedImages: [{ mimeType: "image/png", base64: "" }]
			},
			"id",
			0,
			{ onLostMedia }
		);
		expect(content.map((part) => part.type)).toEqual(["text", "file"]);
		expect(onLostMedia).toHaveBeenCalledTimes(2);
	});
});

describe("a message's JSON form", () => {
	it("moves large bytes out through the given store and leaves the rest in place", async () => {
		const message: ChatMessage = {
			id: "id",
			position: 1,
			role: "assistant",
			content: [
				{ type: "text", text: "Hi", signature: "long signature" },
				{ type: "image", mimeType: "image/png", data: btoa("small") },
				{ type: "image", mimeType: "image/png", data: btoa("a large image"), signature: ref("already there") },
				{
					type: "file",
					name: "a.txt",
					mimeType: "text/plain",
					size: 12,
					lastModified: 1,
					data: new Blob(["a large file"])
				}
			]
		};
		const stored: string[] = [];
		const json = await messageToJson(message, async (bytes) => {
			if (bytes.length < 10) return null;
			stored.push(new TextDecoder().decode(bytes));
			return ref(`blob-${stored.length}`);
		});
		expect(stored.sort()).toEqual(["a large file", "a large image", "long signature"]);
		expect(JSON.stringify(json)).toContain(btoa("small"));
		expect(json).not.toHaveProperty("id");
		expect(await messageToJson(messageFromJson(json, "id", 1), async () => null)).toEqual(json);
		expect(base64Bytes(btoa("small"))).toHaveLength(5);
	});
});
