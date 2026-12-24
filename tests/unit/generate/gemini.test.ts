import type { GenerateContentResponse } from "@google/genai";
import { describe, expect, it, vi } from "vitest";

import { buildGeminiConfig, readGeminiResponse, toGeminiContents } from "../../../src/services/generate/gemini";
import { ReplyBuilder } from "../../../src/services/generate/reply";
import type { GenerateRequest } from "../../../src/types/Generate";

vi.mock("../../../src/services/Settings.service", () => ({ getSettings: vi.fn() }));

const request: GenerateRequest = {
	provider: "gemini",
	model: "gemini-3.5-flash",
	purpose: "chat",
	prompt: { text: "Hello" },
	thinking: { enabled: true, effort: "max" }
};

async function read(chunks: object[], enabled = true) {
	const reply = new ReplyBuilder({ thinking: { enabled, effort: "high" } });
	for (const chunk of chunks) await readGeminiResponse(chunk as GenerateContentResponse, reply);
	return reply.current();
}

// Type 1, down to what Google's SDK is given and returns. The SDK's own requests are not covered.
describe("Gemini adapter", () => {
	it("sends history with every signature on the content it belongs to", () => {
		expect(
			toGeminiContents([
				{ role: "user", pinned: true, content: [{ type: "text", text: "Draw" }] },
				{
					role: "assistant",
					content: [
						{ type: "text", text: "Here." },
						{ type: "text", text: "Done.", signature: "text-signature" },
						{ type: "image", mimeType: "image/png", data: "aW1n", signature: "image-signature" }
					]
				},
				{ role: "user", content: [{ type: "file", mimeType: "text/plain", data: "dGV4dA==", name: "a.txt" }] }
			])
		).toEqual([
			{ role: "user", parts: [{ text: "Draw" }] },
			{
				role: "model",
				parts: [
					{ text: "Here." },
					{ text: "Done.", thoughtSignature: "text-signature" },
					{ inlineData: { data: "aW1n", mimeType: "image/png" }, thoughtSignature: "image-signature" }
				]
			},
			{ role: "user", parts: [{ inlineData: { data: "dGV4dA==", mimeType: "text/plain" } }] }
		]);
	});

	it("sends a thinking level the model has", () => {
		expect(buildGeminiConfig(request).thinkingConfig).toEqual({ includeThoughts: true, thinkingLevel: "HIGH" });
	});

	it("caps the thinking of a suggestion on a model that cannot turn it off", () => {
		const thinking = { enabled: false, effort: "minimal", tokenCap: 128 } as const;
		expect(buildGeminiConfig({ ...request, thinking }).thinkingConfig).toEqual({
			includeThoughts: false,
			thinkingBudget: 128
		});
		expect(buildGeminiConfig({ ...request, model: "gemini-unknown", thinking }).thinkingConfig).toEqual({
			includeThoughts: false,
			thinkingBudget: 0
		});
	});

	it("asks for JSON only when given a schema, and an image model only for an image", () => {
		const schema = { type: "object" };
		expect(buildGeminiConfig({ ...request, responseSchema: { name: "turn", schema } })).toMatchObject({
			responseMimeType: "application/json",
			responseJsonSchema: schema
		});
		expect(buildGeminiConfig(request).responseMimeType).toBe("text/plain");
		expect(buildGeminiConfig({ ...request, imageOnly: true })).toEqual({ responseModalities: ["IMAGE"] });
	});

	const chunk = (parts: object[], extra: object = {}) => ({ candidates: [{ content: { parts }, ...extra }] });
	const chunks = [
		chunk([{ text: "Let me ", thought: true }]),
		chunk([
			{ text: "draw.", thought: true },
			{ inlineData: { data: "c2tldGNo", mimeType: "image/jpeg" }, thought: true }
		]),
		chunk([{ text: "Here " }]),
		chunk([{ text: "you " }]),
		chunk([{ text: "go.", thoughtSignature: "text-signature" }]),
		chunk([{ inlineData: { data: "aW1n", mimeType: "image/png" }, thoughtSignature: "image-signature" }], {
			finishReason: "STOP",
			groundingMetadata: { searchEntryPoint: { renderedContent: "<div>search</div>" } }
		})
	];

	it("reads a stream into reasoning, signed text, images and search suggestions", async () => {
		expect(await read(chunks)).toEqual({
			content: [
				{ type: "reasoning", text: "Let me draw." },
				{ type: "image", mimeType: "image/jpeg", data: "c2tldGNo", fromReasoning: true },
				{ type: "text", text: "Here you " },
				{ type: "text", text: "go.", signature: "text-signature" },
				{ type: "image", mimeType: "image/png", data: "aW1n", signature: "image-signature" }
			],
			text: "Here you go.",
			reasoning: "Let me draw.",
			grounding: "<div>search</div>",
			finishReason: "stop"
		});
	});

	it("leaves out thoughts, drawn ones too, while thinking is off", async () => {
		const reply = await read(chunks, false);
		expect(reply.reasoning).toBe("");
		expect(reply.content.map((part) => part.type)).toEqual(["text", "text", "image"]);
	});

	it.each([
		[
			chunk([], { finishReason: "PROHIBITED_CONTENT", finishMessage: "Not allowed." }),
			"PROHIBITED_CONTENT Not allowed."
		],
		[{ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }, "PROHIBITED_CONTENT"]
	])("reports a reply Google blocked, with its reason", async (response, blockReason) => {
		expect(await read([response])).toMatchObject({ finishReason: "blocked", blockReason });
	});
});
