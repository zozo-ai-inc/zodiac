import type { GenerateRequest, RequestMessage, RequestPart } from "../../types/Generate";
import type { ReasoningDetailMetadata } from "../../types/Message";
import {
	getChatModelDefinition,
	modelSupportsTemperature,
	REASONING_EFFORTS,
	resolveReasoningEffort
} from "../../types/Models";
import type {
	ContentPart,
	Message as OpenRouterMessage,
	ReasoningDetail,
	Request as OpenRouterRequest,
	StreamingChoice
} from "../../types/OpenRouterTypes";
import * as helpers from "../../utils/helpers";
import { createOpenRouterFreeLimitError } from "../../utils/openRouterFreeLimits";
import * as settingsService from "../Settings.service";
import type { ReplyBuilder } from "./reply";
import { readServerSentEvents } from "./sse";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

const TEXT_MIME_TYPES = new Set([
	"application/json",
	"application/xml",
	"application/javascript",
	"application/x-javascript",
	"application/typescript",
	"application/x-typescript"
]);

const isTextMimeType = (mimeType: string) => mimeType.startsWith("text/") || TEXT_MIME_TYPES.has(mimeType);
const toDataUri = (mimeType: string, base64: string) => `data:${mimeType};base64,${base64}`;

function defaultFileName(mimeType: string): string {
	return mimeType === "application/pdf" ? "attachment.pdf" : "attachment.bin";
}

function decodeText(base64: string): string {
	return new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
}

function toContentPart(part: RequestPart): ContentPart {
	if (part.type === "text") return { type: "text", text: part.text };
	if (part.type === "image") return { type: "image_url", image_url: { url: toDataUri(part.mimeType, part.data) } };
	const filename = part.name?.trim() || defaultFileName(part.mimeType);
	if (isTextMimeType(part.mimeType)) {
		return { type: "text", text: `[Attached file: ${filename}]\n${decodeText(part.data)}` };
	}
	return { type: "file", file: { filename, file_data: toDataUri(part.mimeType, part.data) } };
}

function toOpenRouterMessage({ role, content }: RequestMessage): OpenRouterMessage | null {
	const parts = content.filter((part) => part.type !== "text" || part.text.trim()).map(toContentPart);
	if (parts.length === 0) return null;
	return {
		// Providers only accept images from the user, so a generated image is passed back as the user's.
		role: parts.some((part) => part.type === "image_url") ? "user" : role,
		content: parts.length === 1 && parts[0].type === "text" ? parts[0].text : parts
	};
}

async function toRequestPart(file: File): Promise<RequestPart> {
	const mimeType = file.type || "application/octet-stream";
	const data = await helpers.fileToBase64(file);
	return mimeType.startsWith("image/")
		? { type: "image", mimeType, data }
		: { type: "file", mimeType, data, name: file.name };
}

export function buildOpenRouterReasoning({
	model,
	thinking
}: Pick<GenerateRequest, "model" | "thinking">): OpenRouterRequest["reasoning"] | undefined {
	const definition = getChatModelDefinition(model);
	if (!definition?.supportsThinking) return undefined;
	const enabled = thinking?.enabled === true;
	if (!enabled && !definition.requiresThinking) return { effort: "none", exclude: true };
	// A model that cannot turn thinking off runs at its lowest level while thinking is off.
	const effort = resolveReasoningEffort(model, enabled ? thinking.effort : REASONING_EFFORTS[0]);
	return effort ? { effort, exclude: false } : { enabled: true, exclude: false };
}

export async function buildOpenRouterRequest(request: GenerateRequest): Promise<OpenRouterRequest> {
	const { text, files = [], images = [] } = request.prompt;
	const prompt: RequestMessage = {
		role: "user",
		content: [
			...images.map((image): RequestPart => ({ type: "image", ...image })),
			{ type: "text", text },
			...(await Promise.all(files.map(toRequestPart)))
		]
	};
	const messages: OpenRouterMessage[] = [
		...(request.history ?? []).map(toOpenRouterMessage),
		toOpenRouterMessage(prompt) ?? ({ role: "user", content: text } satisfies OpenRouterMessage)
	].filter((message) => message !== null);
	if (request.system?.trim()) messages.unshift({ role: "system", content: request.system.trim() });

	const base = { model: request.model, messages, stream: request.stream === true };
	if (request.imageOnly) return { ...base, modalities: ["image"] };

	const definition = getChatModelDefinition(request.model);
	const { responseSchema } = request;
	return {
		...base,
		max_tokens: request.maxOutputTokens,
		temperature: modelSupportsTemperature(request.model) ? request.temperature : undefined,
		reasoning: buildOpenRouterReasoning(request),
		plugins: request.webSearch ? [{ id: "web" }] : undefined,
		response_format: responseSchema
			? { type: "json_schema", json_schema: { ...responseSchema, strict: true } }
			: undefined,
		provider: definition?.provider === "openrouter" ? { require_parameters: false } : undefined,
		modalities: definition?.supportsImageOutput ? (definition.outputModalities ?? ["text", "image"]) : undefined
	};
}

export async function requestOpenRouter(request: GenerateRequest, reply: ReplyBuilder): Promise<void> {
	const apiKey = settingsService.getSettings().openRouterApiKey.trim();
	if (!apiKey) throw new Error("OpenRouter API key required for the selected model.");

	const response = await fetch(ENDPOINT, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${apiKey}`,
			"Content-Type": "application/json",
			"HTTP-Referer": window.location.origin,
			"X-OpenRouter-Title": "Zozo Chat"
		},
		body: JSON.stringify(await buildOpenRouterRequest(request)),
		signal: request.signal
	});

	if (!response.ok) {
		const failure = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
		const message = failure?.error?.message || `OpenRouter error: ${response.status}`;
		if (response.status === 429 && getChatModelDefinition(request.model)?.free) {
			throw createOpenRouterFreeLimitError(message);
		}
		throw new Error(message);
	}

	let details: ReasoningDetail[] = [];
	const read = async (choice: OpenRouterChoice | undefined) => {
		if (choice?.error?.message) throw new Error(choice.error.message);
		const message = choice?.message ?? choice?.delta;
		const newDetails = Array.isArray(message?.reasoning_details) ? message.reasoning_details : [];
		details = mergeReasoningDetails(details, newDetails);
		await reply.reasoning(message?.reasoning || newDetails.map(reasoningText).join(""));
		await reply.text(contentText(message?.content));
		for (const image of message?.images ?? []) {
			const match = image?.image_url?.url?.match(/^data:([^;]+);base64,(.+)$/);
			if (match) await reply.image({ mimeType: match[1], data: match[2] });
		}
		if (choice?.finish_reason) reply.finished(toFinishReason(choice.finish_reason));
	};

	if (request.stream) {
		for await (const { data } of readServerSentEvents(response, request.signal)) {
			if (data !== "[DONE]") await read(JSON.parse(data).choices?.[0]);
		}
	} else {
		await read((await response.json()).choices?.[0]);
	}
	reply.describeReasoning(details.map((detail) => ({ text: reasoningText(detail), detail: withoutPayload(detail) })));
}

interface OpenRouterMessagePayload {
	content?: unknown;
	reasoning?: string | null;
	reasoning_details?: ReasoningDetail[];
	images?: Array<{ image_url?: { url?: string } }>;
}

type OpenRouterChoice = Pick<StreamingChoice, "error"> & {
	finish_reason?: string | null;
	message?: OpenRouterMessagePayload;
	delta?: OpenRouterMessagePayload;
};

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part) => (part?.type === "text" ? part.text || "" : "")).join("");
}

function toFinishReason(value: string) {
	if (value === "content_filter") return "blocked";
	return value === "stop" || value === "length" ? value : "other";
}

function reasoningText(detail: ReasoningDetail): string {
	const { text, summary } = detail as { text?: string; summary?: string };
	return text || summary || "";
}

function withoutPayload(detail: ReasoningDetail): ReasoningDetailMetadata {
	const {
		data: _data,
		text: _text,
		summary: _summary,
		...metadata
	} = detail as ReasoningDetail & {
		data?: string;
		text?: string;
		summary?: string;
	};
	return metadata;
}

/** Joins the pieces a stream splits each reasoning block into. */
function mergeReasoningDetails(existing: ReasoningDetail[], incoming: ReasoningDetail[]): ReasoningDetail[] {
	const merged = [...existing];
	for (const detail of incoming) {
		const at = merged.findIndex(
			(other) => typeof detail.index === "number" && other.index === detail.index && other.type === detail.type
		);
		if (at < 0) {
			merged.push(detail);
			continue;
		}
		const current = merged[at];
		const join = (key: "text" | "summary" | "data") =>
			current[key] || detail[key] ? { [key]: `${current[key] ?? ""}${detail[key] ?? ""}` } : {};
		merged[at] = { ...current, ...detail, ...join("text"), ...join("summary"), ...join("data") } as ReasoningDetail;
	}
	return merged;
}
