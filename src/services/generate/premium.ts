import type { PremiumEndpoint, PremiumEndpointV2 } from "../../backend-contract/premium-endpoint";
import type { GenerateRequest, RequestPart } from "../../types/Generate";
import { modelRequiresThinking, REASONING_EFFORTS, resolveReasoningEffort } from "../../types/Models";
import { getAuthHeaders, PRO_REQUEST_ENDPOINT } from "../Supabase.service";
import type { ReplyBuilder } from "./reply";
import { readServerSentEvents } from "./sse";

export function buildPremiumRequest(request: GenerateRequest): PremiumEndpointV2.Request {
	return {
		format: 2,
		purpose: request.purpose,
		chatId: request.chatId,
		model: request.model,
		system: request.system,
		messages: [
			...(request.history ?? []).map((message) => ({ ...message, content: message.content.map(unsigned) })),
			{ role: "user", content: [{ type: "text", text: request.prompt.text }] }
		],
		stream: request.stream === true,
		maxOutputTokens: request.maxOutputTokens,
		temperature: request.temperature,
		reasoning: buildReasoning(request),
		webSearch: request.webSearch,
		responseSchema: request.responseSchema?.schema
	};
}

function unsigned(part: RequestPart): PremiumEndpointV2.ContentPart {
	if (part.type === "file") return part;
	const { signature: _signature, ...rest } = part;
	return rest;
}

function buildReasoning({ model, thinking }: GenerateRequest): PremiumEndpointV2.Request["reasoning"] {
	const enabled = thinking?.enabled === true;
	if (!enabled && !modelRequiresThinking(model)) return { enabled: false };
	// A model that cannot turn thinking off runs at its lowest level while thinking is off. Models without levels still
	// get an effort, which turns thinking on at the model's default.
	const requested = enabled ? thinking.effort : REASONING_EFFORTS[0];
	return { enabled, effort: resolveReasoningEffort(model, requested) ?? requested };
}

type StreamEvent = {
	[Name in keyof PremiumEndpointV2.StreamEvents]: { event: Name; data: PremiumEndpointV2.StreamEvents[Name] };
}[keyof PremiumEndpointV2.StreamEvents];

export async function requestPremium(request: GenerateRequest, reply: ReplyBuilder): Promise<void> {
	const body = JSON.stringify(buildPremiumRequest(request));
	const files = request.prompt.files ?? [];
	const init: RequestInit = { method: "POST", signal: request.signal };
	if (files.length > 0) {
		const form = new FormData();
		form.append("request", body);
		for (const file of files) form.append("files", file);
		init.headers = await getAuthHeaders();
		init.body = form;
	} else {
		init.headers = { ...(await getAuthHeaders()), "Content-Type": "application/json" };
		init.body = body;
	}

	const response = await fetch(PRO_REQUEST_ENDPOINT, init);
	if (!response.ok) {
		const failure = (await response.json().catch(() => null)) as PremiumEndpoint.ErrorResponse | null;
		reply.requestId(failure?.requestId);
		const detail = failure?.error ? ` - ${failure.error}` : "";
		throw new Error(`Edge function error: ${response.status}${detail}`);
	}

	if (!request.stream) {
		const whole = (await response.json()) as PremiumEndpointV2.Response;
		reply.requestId(whole.requestId);
		await reply.reasoning(whole.reasoning);
		await reply.text(whole.text);
		for (const image of whole.images) await reply.image(image);
		reply.finished(toFinishReason(whole.finishReason));
		return;
	}

	for await (const { event, data } of readServerSentEvents(response, request.signal)) {
		const message = { event, data: JSON.parse(data) } as StreamEvent;
		if (message.event === "start") reply.requestId(message.data.requestId);
		else if (message.event === "text") await reply.text(message.data.delta);
		else if (message.event === "reasoning") await reply.reasoning(message.data.delta);
		else if (message.event === "image") await reply.image(message.data);
		else if (message.event === "restart") await reply.restart();
		else if (message.event === "error") throw new Error(message.data.message || "The response failed.");
		else if (message.event === "end") reply.finished(toFinishReason(message.data.finishReason));
	}
}

function toFinishReason(value: string) {
	return value === "stop" || value === "length" || value === "blocked" ? value : "other";
}
