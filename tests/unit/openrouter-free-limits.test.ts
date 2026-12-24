import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/services/Supabase.service", () => ({}));
vi.mock("../../src/services/Settings.service", () => ({ getSettings: () => ({ openRouterApiKey: "test-key" }) }));

import { generate } from "../../src/services/Generate.service";
import { OpenRouterFreeLimitError } from "../../src/utils/openRouterFreeLimits";

afterEach(() => {
	vi.unstubAllGlobals();
});

// Only the network is stubbed: the 429 body is shaped like OpenRouter's error response.
function stubOpenRouterRateLimit(providerMessage: string): void {
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(JSON.stringify({ error: { code: 429, message: providerMessage } }), {
					status: 429,
					headers: { "Content-Type": "application/json" }
				})
		)
	);
}

function requestWith(model: string) {
	return generate({ provider: "openrouter", model, purpose: "chat", prompt: { text: "hi" } });
}

describe("OpenRouter free-model rate limits on an own key", () => {
	it("explains that the free daily limit was reached and when it resets", async () => {
		stubOpenRouterRateLimit(
			"Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day"
		);

		const error = await requestWith("z-ai/glm-5.3:free").catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(OpenRouterFreeLimitError);
		expect((error as OpenRouterFreeLimitError).title).toBe("Daily free limit reached");
		expect((error as Error).message).toContain("resets at 00:00 UTC");
		expect((error as Error).message).toContain("50 a day");
	});

	it("explains the per-minute limit without calling it the daily limit", async () => {
		stubOpenRouterRateLimit("Rate limit exceeded: free-models-per-min.");

		const error = await requestWith("openrouter/free").catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(OpenRouterFreeLimitError);
		expect((error as OpenRouterFreeLimitError).title).toBe("Too many free requests");
		expect((error as Error).message).not.toContain("00:00 UTC");
	});

	it("reports an upstream provider's 429 on a free model as the model being busy", async () => {
		stubOpenRouterRateLimit("google/gemma-4-31b-it:free is temporarily rate-limited upstream.");

		const error = await requestWith("google/gemma-4-31b-it:free").catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(OpenRouterFreeLimitError);
		expect((error as OpenRouterFreeLimitError).title).toBe("Free model busy");
	});

	it("passes OpenRouter's own message through for a paid model's 429", async () => {
		stubOpenRouterRateLimit("Rate limit exceeded for this key.");

		const error = await requestWith("z-ai/glm-5.3").catch((caught: unknown) => caught);

		expect(error).not.toBeInstanceOf(OpenRouterFreeLimitError);
		expect((error as Error).message).toBe("Rate limit exceeded for this key.");
	});
});
