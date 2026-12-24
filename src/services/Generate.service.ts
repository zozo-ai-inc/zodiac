/**
 * Every reply the app asks a model for goes through generate(): chats of every kind, narrator turns, chat titles,
 * suggestions and images on the user's own keys. Callers describe the request in our own format and never see a
 * provider's; each provider has one adapter in ./generate/.
 */
import type { GenerateProvider, GenerateReply, GenerateRequest } from "../types/Generate";
import { isOpenRouterModel } from "../types/Models";
import { requestGemini } from "./generate/gemini";
import { requestOpenRouter } from "./generate/openRouter";
import { requestPremium } from "./generate/premium";
import { ReplyBuilder } from "./generate/reply";
import type { getSettings } from "./Settings.service";

/** Thrown when the caller's signal stops a request, with what had arrived until then. */
export class GenerateAbortedError extends Error {
	constructor(readonly reply: GenerateReply) {
		super("Aborted");
		this.name = "AbortError";
	}
}

const ADAPTERS: Record<GenerateProvider, (request: GenerateRequest, reply: ReplyBuilder) => Promise<void>> = {
	premium: requestPremium,
	openrouter: requestOpenRouter,
	gemini: requestGemini
};

/** Which provider serves a chat model. */
export function providerForModel(model: string, usePremiumEndpoint: boolean): GenerateProvider {
	if (usePremiumEndpoint) return "premium";
	return isOpenRouterModel(model) ? "openrouter" : "gemini";
}

/** The user's own settings for a reply in a chat. */
export function replySettings(
	settings: ReturnType<typeof getSettings>
): Pick<GenerateRequest, "model" | "stream" | "maxOutputTokens" | "temperature" | "thinking"> {
	return {
		model: settings.model,
		stream: settings.streamResponses,
		maxOutputTokens: parseInt(settings.maxTokens),
		temperature: parseInt(settings.temperature) / 100,
		thinking: { enabled: settings.enableThinking, effort: settings.reasoningEffort }
	};
}

/** A blocked reply is returned, not thrown: only the caller knows whether a partial reply is worth keeping. */
export async function generate(request: GenerateRequest): Promise<GenerateReply> {
	const reply = new ReplyBuilder(request);
	try {
		request.signal?.throwIfAborted();
		await ADAPTERS[request.provider](request, reply);
		request.signal?.throwIfAborted();
	} catch (error) {
		if (request.signal?.aborted) throw new GenerateAbortedError(reply.current());
		throw error;
	}
	return reply.current();
}
