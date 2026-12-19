// OpenRouter rate-limits free models per account: 20 requests a minute, and 50 a day for accounts that never
// bought credits (1,000 once they have bought $10). The daily count resets at 00:00 UTC.
export class OpenRouterFreeLimitError extends Error {
	readonly title: string;

	constructor(title: string, message: string) {
		super(message);
		this.name = "OpenRouterFreeLimitError";
		this.title = title;
	}
}

// Turns OpenRouter's 429 for a free model into an explanation. OpenRouter names the exhausted limit in its
// error message ("Rate limit exceeded: free-models-per-day" / "free-models-per-min").
export function createOpenRouterFreeLimitError(providerMessage: string): OpenRouterFreeLimitError {
	if (/per-day/i.test(providerMessage)) {
		return new OpenRouterFreeLimitError(
			"Daily free limit reached",
			"You've used all of today's free OpenRouter requests (50 a day, or 1,000 a day once your OpenRouter account has bought $10 of credits). The limit resets at 00:00 UTC."
		);
	}

	if (/per-min/i.test(providerMessage)) {
		return new OpenRouterFreeLimitError(
			"Too many free requests",
			"Free OpenRouter models take up to 20 requests a minute. Wait a minute and try again."
		);
	}

	// Any other 429 comes from the provider behind the free model shedding load, not from the account's
	// limits, so it is not reported as a daily limit.
	return new OpenRouterFreeLimitError(
		"Free model busy",
		"This free model is overloaded right now. Try again shortly, or pick another free model."
	);
}
