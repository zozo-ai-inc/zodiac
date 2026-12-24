import {
	BlockedReason,
	createPartFromUri,
	FinishReason,
	GoogleGenAI,
	HarmBlockThreshold,
	HarmCategory,
	type Content,
	type GenerateContentConfig,
	type GenerateContentResponse,
	type Part,
	type ThinkingConfig,
	type ThinkingLevel
} from "@google/genai";
import type { GenerateRequest, RequestMessage } from "../../types/Generate";
import { modelRequiresThinking, REASONING_EFFORTS, resolveReasoningEffort } from "../../types/Models";
import * as settingsService from "../Settings.service";
import type { ReplyBuilder } from "./reply";

/**
 * Google signs what a Gemini model writes and can refuse a history whose model messages lack a signature. This value,
 * which Google accepts in place of one, marks content that no Gemini chat model wrote, such as our own caption for an
 * image from an image model.
 */
export const UNSIGNED_MODEL_CONTENT = "skip_thought_signature_validator";

const SAFETY_FILTERS_OFF = [
	HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
	HarmCategory.HARM_CATEGORY_CIVIC_INTEGRITY,
	HarmCategory.HARM_CATEGORY_HATE_SPEECH,
	HarmCategory.HARM_CATEGORY_HARASSMENT,
	HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT
].map((category) => ({ category, threshold: HarmBlockThreshold.OFF }));

export function toGeminiContents(messages: RequestMessage[]): Content[] {
	return messages.map(({ role, content }) => ({
		role: role === "assistant" ? "model" : "user",
		parts: content.map((part): Part => {
			if (part.type === "file") return { inlineData: { data: part.data, mimeType: part.mimeType } };
			const signed = part.signature ? { thoughtSignature: part.signature } : {};
			return part.type === "text"
				? { text: part.text, ...signed }
				: { inlineData: { data: part.data, mimeType: part.mimeType }, ...signed };
		})
	}));
}

export function buildGeminiThinkingConfig({ model, thinking }: GenerateRequest): ThinkingConfig {
	const enabled = thinking?.enabled === true;
	if (!enabled && !modelRequiresThinking(model)) return { includeThoughts: false, thinkingBudget: 0 };
	if (!enabled && thinking?.tokenCap) return { includeThoughts: false, thinkingBudget: thinking.tokenCap };
	// A model that cannot turn thinking off runs at its lowest level while thinking is off.
	const effort = resolveReasoningEffort(model, enabled ? thinking.effort : REASONING_EFFORTS[0]);
	return effort
		? { includeThoughts: enabled, thinkingLevel: effort.toUpperCase() as ThinkingLevel }
		: { includeThoughts: enabled, thinkingBudget: -1 };
}

export function buildGeminiConfig(request: GenerateRequest): GenerateContentConfig {
	if (request.imageOnly) return { abortSignal: request.signal, responseModalities: ["IMAGE"] };
	return {
		abortSignal: request.signal,
		safetySettings: SAFETY_FILTERS_OFF,
		systemInstruction: request.system,
		maxOutputTokens: request.maxOutputTokens,
		temperature: request.temperature,
		responseMimeType: request.responseSchema ? "application/json" : "text/plain",
		responseJsonSchema: request.responseSchema?.schema,
		tools: request.webSearch ? [{ googleSearch: {} }] : undefined,
		thinkingConfig: buildGeminiThinkingConfig(request)
	};
}

export async function requestGemini(request: GenerateRequest, reply: ReplyBuilder): Promise<void> {
	const apiKey = settingsService.getSettings().geminiApiKey.trim();
	if (!apiKey) throw new Error("Gemini API key required for the selected model.");
	const ai = new GoogleGenAI({ apiKey });

	const { text, files = [], images = [] } = request.prompt;
	const uploads = await Promise.all(files.map((file) => ai.files.upload({ file })));
	const parameters = {
		model: request.model,
		contents: [
			...toGeminiContents(request.history ?? []),
			{
				role: "user",
				parts: [
					...images.map((image) => ({ inlineData: image })),
					{ text },
					...uploads.map((upload) => createPartFromUri(upload.uri!, upload.mimeType!))
				]
			}
		],
		config: buildGeminiConfig(request)
	};

	if (!request.stream) {
		await readGeminiResponse(await ai.models.generateContent(parameters), reply);
		return;
	}
	for await (const chunk of await ai.models.generateContentStream(parameters)) {
		request.signal?.throwIfAborted();
		await readGeminiResponse(chunk, reply);
	}
}

/** Reads a whole response or one chunk of a streamed one. */
export async function readGeminiResponse(response: GenerateContentResponse, reply: ReplyBuilder): Promise<void> {
	const candidate = response.candidates?.[0];
	for (const part of candidate?.content?.parts ?? []) {
		if (part.inlineData) {
			await reply.image({
				mimeType: part.inlineData.mimeType || "image/png",
				data: part.inlineData.data ?? "",
				...(part.thoughtSignature ? { signature: part.thoughtSignature } : {}),
				...(part.thought ? { fromReasoning: true } : {})
			});
		} else if (part.thought) {
			await reply.reasoning(part.text ?? "");
		} else {
			await reply.text(part.text ?? "", part.thoughtSignature);
		}
	}

	const grounding = candidate?.groundingMetadata?.searchEntryPoint?.renderedContent;
	if (grounding) await reply.groundedBy(grounding);

	const reason = candidate?.finishReason ?? response.promptFeedback?.blockReason;
	if (!reason) return;
	const isBlocked =
		reason === FinishReason.PROHIBITED_CONTENT ||
		reason === FinishReason.OTHER ||
		reason === BlockedReason.PROHIBITED_CONTENT;
	if (isBlocked) {
		reply.finished("blocked", [reason, candidate?.finishMessage].filter(Boolean).join(" "));
	} else {
		reply.finished(reason === FinishReason.STOP ? "stop" : reason === FinishReason.MAX_TOKENS ? "length" : "other");
	}
}
