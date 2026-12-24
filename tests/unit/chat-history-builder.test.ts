import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/services/BlobStore.service", () => ({
	downloadDecryptedBlob: vi.fn(async (ref: { blobId: string }) => ({
		data: new TextEncoder().encode(ref.blobId),
		mimeType: "image/png"
	})),
	uint8ArrayToBase64: (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)),
	uint8ArrayToBlob: (bytes: Uint8Array<ArrayBuffer>, type: string) => new Blob([bytes], { type })
}));
vi.mock("../../src/services/Parser.service", () => ({}));
vi.mock("../../src/services/Settings.service", () => ({}));

import { buildPersonalityInstructionMessages } from "../../src/utils/personalityMarkers";
import { toRequestMessage } from "../../src/utils/chatHistoryBuilder";
import { buildGroupChatHistory } from "../../src/utils/groupChatHistory";
import { makeChat } from "../fixtures/chats";
import { makeModelMessage, makeUserMessage } from "../fixtures/messages";
import { makePersona } from "../fixtures/personas";

const blobRef = (blobId: string) => ({ __blob: true as const, blobId, mimeType: "image/png", size: 5, iv: "00" });

describe("what a model is sent of a stored message", () => {
	it("sends text, attachments and images, and leaves reasoning out", async () => {
		const file = new File(["notes"], "notes.txt", { type: "text/plain" });
		expect(
			await toRequestMessage(makeUserMessage("Look", { parts: [{ text: "Look", attachments: [file] }] }))
		).toEqual({
			role: "user",
			content: [
				{ type: "text", text: "Look" },
				{ type: "file", mimeType: "text/plain", data: btoa("notes"), name: "notes.txt" }
			]
		});
		expect(
			await toRequestMessage(
				makeModelMessage("", {
					thinking: "secret",
					parts: [{ text: "secret", thought: true }, { text: "Here" }],
					generatedImages: [
						{ mimeType: "image/png", base64: "c2tldGNo", thought: true },
						{ mimeType: "image/png", base64: "aW1n" }
					]
				})
			)
		).toEqual({
			role: "assistant",
			content: [
				{ type: "text", text: "Here" },
				{ type: "image", mimeType: "image/png", data: "aW1n" }
			]
		});
		expect(await toRequestMessage(makeModelMessage("", { parts: [{ text: "secret", thought: true }] }))).toBeNull();
	});

	it("loads media kept in cloud storage", async () => {
		const placeholder = Object.assign(new File([], "a.png", { type: "image/png" }), { _blobRef: blobRef("file") });
		const stored = makeUserMessage("", { parts: [{ text: "", attachments: [placeholder] }] });
		expect((await toRequestMessage(stored))?.content).toEqual([
			{ type: "image", mimeType: "image/png", data: btoa("file") }
		]);
		const generated = makeModelMessage("", {
			generatedImages: [{ mimeType: "image/png", base64: "", _blobRef: blobRef("generated") }]
		});
		expect((await toRequestMessage(generated))?.content).toEqual([
			{ type: "image", mimeType: "image/png", data: btoa("generated") }
		]);
	});

	it("returns Google's signatures for its own models only, each on the last part that carries it", async () => {
		const parts = [
			{ text: "Clocks ", thoughtSignature: "signature" },
			{ text: "tick.", thoughtSignature: "signature" }
		];
		const signed = await toRequestMessage(makeModelMessage("", { parts, originModel: "gemini-3.5-flash" }));
		expect(signed?.content).toEqual([
			{ type: "text", text: "Clocks " },
			{ type: "text", text: "tick.", signature: "signature" }
		]);
		const other = await toRequestMessage(makeModelMessage("", { parts, originModel: "openai/gpt-5.4" }));
		expect(JSON.stringify(other)).not.toContain("signature");
	});

	it("says once who wrote each visible message of a group chat", async () => {
		const chat = makeChat({
			content: [
				makeModelMessage("Night falls.", { personalityid: "__narrator__" }),
				makeUserMessage("Hello"),
				makeUserMessage("__user_skip_turn__", { hidden: true }),
				makeModelMessage("", { personalityid: "a", parts: [{ text: "Good " }, { text: "evening." }] }),
				makeModelMessage("Ahoy", { personalityid: "gone" })
			]
		});
		const history = await buildGroupChatHistory(chat, {
			speakerNameById: new Map([["a", "Ada"]]),
			userName: "Sam"
		});
		expect(history.map(({ content }) => content.map((part) => part.type === "text" && part.text).join(""))).toEqual(
			["Narrator: Night falls.", "Sam: Hello", "Ada: Good evening.", "Unknown: Ahoy"]
		);
	});

	it("introduces a persona as alternating turns, with its tone examples", () => {
		const messages = buildPersonalityInstructionMessages(makePersona({ name: "Ada", toneExamples: ["I tick."] }));
		expect(messages.map((message) => message.role)).toEqual(Array(4).fill(["user", "assistant"]).flat());
		expect(JSON.stringify(messages)).toContain("I tick.");
		expect(buildPersonalityInstructionMessages(makePersona({ toneExamples: [] }))).toHaveLength(2);
	});
});
