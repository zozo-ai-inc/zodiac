import { afterEach, describe, expect, it, vi } from "vitest";

import { generate } from "../../../src/services/Generate.service";
import { buildPremiumRequest } from "../../../src/services/generate/premium";
import type { GenerateReply, GenerateRequest } from "../../../src/types/Generate";
import { stubFetch } from "../../helpers/providers";

vi.mock("../../../src/services/Settings.service", () => ({ getSettings: vi.fn() }));
vi.mock("../../../src/services/Supabase.service", () => ({
	PRO_REQUEST_ENDPOINT: "https://example.test/premium",
	getAuthHeaders: async () => ({ Authorization: "Bearer token" })
}));

const request: GenerateRequest = {
	provider: "premium",
	model: "openai/gpt-5.4",
	purpose: "chat",
	prompt: { text: "Hello" },
	thinking: { enabled: true, effort: "high" }
};
const event = (name: string, data: object) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

// Type 1. The endpoint's side of this format is tested in the backend repository.
describe("premium endpoint adapter", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("sends the conversation in our own format, without Google's signatures", () => {
		expect(
			buildPremiumRequest({
				...request,
				chatId: "chat-1",
				system: "Be kind.",
				stream: true,
				maxOutputTokens: 100,
				temperature: 0.5,
				webSearch: true,
				responseSchema: { name: "turn", schema: { type: "object" } },
				history: [
					{ role: "user", pinned: true, content: [{ type: "text", text: "Persona" }] },
					{
						role: "assistant",
						content: [
							{ type: "text", text: "Hi", signature: "text-signature" },
							{ type: "image", mimeType: "image/png", data: "aW1n", signature: "image-signature" },
							{ type: "file", mimeType: "text/plain", data: "dGV4dA==", name: "a.txt" }
						]
					}
				]
			})
		).toEqual({
			format: 2,
			purpose: "chat",
			chatId: "chat-1",
			model: "openai/gpt-5.4",
			system: "Be kind.",
			messages: [
				{ role: "user", pinned: true, content: [{ type: "text", text: "Persona" }] },
				{
					role: "assistant",
					content: [
						{ type: "text", text: "Hi" },
						{ type: "image", mimeType: "image/png", data: "aW1n" },
						{ type: "file", mimeType: "text/plain", data: "dGV4dA==", name: "a.txt" }
					]
				},
				{ role: "user", content: [{ type: "text", text: "Hello" }] }
			],
			stream: true,
			maxOutputTokens: 100,
			temperature: 0.5,
			reasoning: { enabled: true, effort: "high" },
			webSearch: true,
			responseSchema: { type: "object" }
		});
	});

	it.each([
		[
			"the chosen effort moved to the model's nearest level",
			"openai/gpt-5.4",
			true,
			{ enabled: true, effort: "xhigh" }
		],
		["no effort while thinking is off", "openai/gpt-5.4", false, { enabled: false }],
		[
			"the lowest level for a model that cannot turn thinking off",
			"google/gemini-3.5-flash",
			false,
			{ enabled: false, effort: "minimal" }
		]
	])("sends %s", (_name, model, enabled, reasoning) => {
		expect(buildPremiumRequest({ ...request, model, thinking: { enabled, effort: "max" } }).reasoning).toEqual(
			reasoning
		);
	});

	it("uploads attachments next to the request", async () => {
		const fetchMock = stubFetch({ requestId: "ab12", text: "Seen.", images: [] });
		const file = new File(["notes"], "notes.txt", { type: "text/plain" });

		await generate({ ...request, prompt: { text: "Look", files: [file] } });

		const form = fetchMock.mock.calls[0][1].body as FormData;
		expect(form.getAll("files")).toEqual([file]);
		expect(JSON.parse(String(form.get("request"))).messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "Look" }] }
		]);
	});

	const streamed = [
		": keep-alive\n\n",
		event("start", { requestId: "ab12" }),
		event("reasoning", { delta: "Hm." }),
		event("text", { delta: "Grüß " }),
		event("text", { delta: "dich 👋" }),
		event("image", { mimeType: "image/png", data: "aW1n" }),
		event("end", { finishReason: "stop" })
	].join("");
	const expected: GenerateReply = {
		content: [
			{ type: "reasoning", text: "Hm." },
			{ type: "text", text: "Grüß dich 👋" },
			{ type: "image", mimeType: "image/png", data: "aW1n" }
		],
		text: "Grüß dich 👋",
		reasoning: "Hm.",
		grounding: "",
		finishReason: "stop"
	};

	it("reads a stream whatever its line breaks and wherever the network cuts it", async () => {
		for (const text of [streamed, streamed.replaceAll("\n", "\r\n")]) {
			const bytes = new TextEncoder().encode(text);
			for (const size of [1, 7, bytes.length]) {
				const pieces = Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
					bytes.slice(index * size, (index + 1) * size)
				);
				stubFetch(pieces);
				const onRequestId = vi.fn();
				expect(await generate({ ...request, stream: true, onRequestId })).toEqual(expected);
				expect(onRequestId.mock.calls).toEqual([["ab12"]]);
			}
		}
	});

	it("reads a whole reply as the same reply", async () => {
		stubFetch({
			requestId: "ab12",
			text: "Grüß dich 👋",
			reasoning: "Hm.",
			images: [{ mimeType: "image/png", data: "aW1n" }],
			finishReason: "stop"
		});
		expect(await generate(request)).toEqual(expected);
	});

	it("drops what was shown when the reply starts over", async () => {
		stubFetch(event("text", { delta: "First try" }) + event("restart", {}) + event("text", { delta: "Second" }));
		const shown: string[] = [];
		const reply = await generate({ ...request, stream: true, onUpdate: ({ text }) => void shown.push(text) });
		expect(shown).toEqual(["First try", "", "Second"]);
		expect(reply.text).toBe("Second");
	});

	it("hides reasoning while thinking is off", async () => {
		stubFetch(streamed);
		const reply = await generate({ ...request, stream: true, thinking: { enabled: false, effort: "high" } });
		expect(reply.reasoning).toBe("");
		expect(reply.content[0].type).toBe("text");
	});

	it("throws the endpoint's message when a stream or a request fails, and still reports the request id", async () => {
		const onRequestId = vi.fn();
		stubFetch(event("start", { requestId: "ab12" }) + event("error", { message: "Went wrong midway." }));
		await expect(generate({ ...request, stream: true, onRequestId })).rejects.toThrow("Went wrong midway.");
		stubFetch({ requestId: "cd34", error: "Insufficient Mega Credits" }, 403);
		await expect(generate({ ...request, onRequestId })).rejects.toThrow("403 - Insufficient Mega Credits");
		expect(onRequestId.mock.calls).toEqual([["ab12"], ["cd34"]]);
	});

	it("keeps what had arrived when the user stops the reply", async () => {
		stubFetch([event("text", { delta: "Half a" }), event("text", { delta: " sentence" })]);
		const controller = new AbortController();
		const stopped = generate({
			...request,
			stream: true,
			signal: controller.signal,
			onUpdate: () => controller.abort()
		});
		await expect(stopped).rejects.toMatchObject({
			name: "AbortError",
			reply: { text: expect.stringContaining("Half a") }
		});
	});
});
