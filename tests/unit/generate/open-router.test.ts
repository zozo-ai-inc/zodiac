import { afterEach, describe, expect, it, vi } from "vitest";

import { generate } from "../../../src/services/Generate.service";
import { buildOpenRouterReasoning, buildOpenRouterRequest } from "../../../src/services/generate/openRouter";
import type { GenerateRequest } from "../../../src/types/Generate";
import { stubFetch } from "../../helpers/providers";

vi.mock("../../../src/services/Supabase.service", () => ({}));
vi.mock("../../../src/services/Settings.service", () => ({ getSettings: () => ({ openRouterApiKey: " test-key " }) }));

const request: GenerateRequest = {
	provider: "openrouter",
	model: "openai/gpt-5.4",
	purpose: "chat",
	prompt: { text: "Hello" },
	thinking: { enabled: true, effort: "high" }
};

describe("OpenRouter adapter", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("sends history, with a model's image passed back as the user's", async () => {
		const { messages } = await buildOpenRouterRequest({
			...request,
			system: " Be kind. ",
			history: [
				{ role: "user", content: [{ type: "text", text: "Draw" }] },
				{
					role: "assistant",
					content: [
						{ type: "text", text: "Here.", signature: "google-signature" },
						{ type: "image", mimeType: "image/png", data: "aW1n", signature: "google-signature" }
					]
				},
				{ role: "assistant", content: [{ type: "text", text: "  " }] },
				{
					role: "user",
					content: [
						{ type: "file", mimeType: "text/plain", data: btoa("the notes"), name: "notes.txt" },
						{ type: "file", mimeType: "application/pdf", data: "JVBERg==" }
					]
				}
			]
		});

		expect(messages).toEqual([
			{ role: "system", content: "Be kind." },
			{ role: "user", content: "Draw" },
			{
				role: "user",
				content: [
					{ type: "text", text: "Here." },
					{ type: "image_url", image_url: { url: "data:image/png;base64,aW1n" } }
				]
			},
			{
				role: "user",
				content: [
					{ type: "text", text: "[Attached file: notes.txt]\nthe notes" },
					{
						type: "file",
						file: { filename: "attachment.pdf", file_data: "data:application/pdf;base64,JVBERg==" }
					}
				]
			},
			{ role: "user", content: "Hello" }
		]);
	});

	it("sends this turn's attachments, web search and response schema", async () => {
		const built = await buildOpenRouterRequest({
			...request,
			prompt: { text: "Look", files: [new File(["abc"], "a.png", { type: "image/png" })] },
			webSearch: true,
			responseSchema: { name: "turn", schema: { type: "object" } }
		});
		expect(built.messages).toEqual([
			{
				role: "user",
				content: [
					{ type: "text", text: "Look" },
					{ type: "image_url", image_url: { url: `data:image/png;base64,${btoa("abc")}` } }
				]
			}
		]);
		expect(built).toMatchObject({
			plugins: [{ id: "web" }],
			response_format: {
				type: "json_schema",
				json_schema: { name: "turn", strict: true, schema: { type: "object" } }
			}
		});
	});

	it("asks an image model for an image and nothing else", async () => {
		const images = [{ mimeType: "image/png", data: "aW1n" }];
		expect(
			await buildOpenRouterRequest({ ...request, imageOnly: true, prompt: { text: "Make it blue", images } })
		).toEqual({
			model: "openai/gpt-5.4",
			stream: false,
			modalities: ["image"],
			messages: [
				{
					role: "user",
					content: [
						{ type: "image_url", image_url: { url: "data:image/png;base64,aW1n" } },
						{ type: "text", text: "Make it blue" }
					]
				}
			]
		});
	});

	it.each([
		[
			"the chosen effort moved to the model's nearest level",
			"openai/gpt-5.4",
			true,
			{ effort: "xhigh", exclude: false }
		],
		["none for a model that can turn thinking off", "openai/gpt-5.4", false, { effort: "none", exclude: true }],
		[
			"the lowest level for a model that cannot",
			"google/gemini-3.5-flash",
			false,
			{ effort: "minimal", exclude: false }
		],
		["no reasoning settings for an unknown model", "vendor/unknown", true, undefined]
	])("sends %s", (_name, model, enabled, reasoning) => {
		expect(buildOpenRouterReasoning({ model, thinking: { enabled, effort: "max" } })).toEqual(reasoning);
	});

	const reasoningBlock = { type: "reasoning.text", format: "anthropic-claude-v1", index: 0 };
	const encrypted = { type: "reasoning.encrypted", data: "c2VjcmV0", format: "google-gemini-v1", index: 1 };
	const image = { type: "image_url", image_url: { url: "data:image/png;base64,aW1n" } };
	const expected = {
		content: [
			{ type: "reasoning", text: "Hm. Well.", detail: { ...reasoningBlock, signature: "claude-signature" } },
			{ type: "text", text: "Hello" },
			{ type: "image", mimeType: "image/png", data: "aW1n" }
		],
		text: "Hello",
		reasoning: "Hm. Well.",
		grounding: "",
		finishReason: "stop"
	};

	it("reads a stream and a whole reply as the same reply", async () => {
		const chunk = (delta: object, finish_reason: string | null = null) =>
			`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`;
		stubFetch([
			": OPENROUTER PROCESSING\n\n",
			chunk({ reasoning: "Hm. ", reasoning_details: [{ ...reasoningBlock, text: "Hm. " }] }),
			chunk({
				reasoning: "Well.",
				reasoning_details: [{ ...reasoningBlock, text: "Well.", signature: "claude-signature" }]
			}),
			chunk({ reasoning_details: [encrypted] }),
			chunk({ content: "Hel" }),
			chunk({ content: "lo" }),
			chunk({ images: [image] }),
			chunk({}, "stop"),
			`data: ${JSON.stringify({ choices: [], usage: {} })}\n\n`,
			"data: [DONE]\n\n"
		]);
		expect(await generate({ ...request, stream: true })).toEqual(expected);

		stubFetch({
			choices: [
				{
					finish_reason: "stop",
					message: {
						content: "Hello",
						reasoning: "Hm. Well.",
						reasoning_details: [
							{ ...reasoningBlock, text: "Hm. Well.", signature: "claude-signature" },
							encrypted
						],
						images: [image]
					}
				}
			]
		});
		expect(await generate(request)).toEqual(expected);
	});

	it("throws the provider's message when a request fails or breaks midway", async () => {
		stubFetch({ error: { message: "No credits" } }, 402);
		await expect(generate(request)).rejects.toThrow("No credits");
		stubFetch(`data: ${JSON.stringify({ choices: [{ error: { message: "Provider died" }, delta: {} }] })}\n\n`);
		await expect(generate({ ...request, stream: true })).rejects.toThrow("Provider died");
	});

	it("reports a filtered reply as blocked", async () => {
		stubFetch({ choices: [{ finish_reason: "content_filter", message: { content: "" } }] });
		expect((await generate(request)).finishReason).toBe("blocked");
	});
});
