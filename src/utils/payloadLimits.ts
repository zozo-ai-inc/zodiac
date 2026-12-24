import { BUNDLED_MODEL_CATALOG } from "../backend-contract/bundled-model-catalog";
import type { ModelCatalog } from "../backend-contract/model-catalog";
import type { SubscriptionTier } from "../types/Supabase";

// Per paid plan. Set by the backend, which enforces the same limits; replaced when a newer catalog is applied.
export let MESSAGE_CHARACTER_LIMITS = BUNDLED_MODEL_CATALOG.messages.characterLimits;

export function applyMessageLimits(messages: ModelCatalog["messages"]): void {
	MESSAGE_CHARACTER_LIMITS = messages.characterLimits;
}

export const MESSAGE_LIMIT_INDICATOR_REMAINING_THRESHOLD = 1000;

export interface MessagePayloadLimitState {
	limit: number | null;
	characterCount: number;
	remaining: number | null;
	isNearLimit: boolean;
	isOverLimit: boolean;
}

export function getPremiumMessageCharacterLimit(
	tier: SubscriptionTier | null | undefined,
	isPremiumEndpointPreferred: boolean
): number | null {
	if (!isPremiumEndpointPreferred || (tier !== "pro" && tier !== "pro_plus" && tier !== "max")) {
		return null;
	}

	return MESSAGE_CHARACTER_LIMITS[tier] ?? null;
}

export function countMessageCharacters(message: string): number {
	return Array.from(message).length;
}

export function truncateToCharacterLimit(message: string, limit: number): string {
	if (limit <= 0) {
		return "";
	}
	return Array.from(message).slice(0, limit).join("");
}

export function getMessagePayloadLimitState(message: string, limit: number | null): MessagePayloadLimitState {
	const characterCount = countMessageCharacters(message);

	if (limit === null) {
		return {
			limit,
			characterCount,
			remaining: null,
			isNearLimit: false,
			isOverLimit: false
		};
	}

	return {
		limit,
		characterCount,
		remaining: Math.max(0, limit - characterCount),
		isNearLimit: limit - characterCount <= MESSAGE_LIMIT_INDICATOR_REMAINING_THRESHOLD,
		isOverLimit: characterCount > limit
	};
}

export function validateMessagePayloadLimit(message: string, limit: number | null): MessagePayloadLimitState {
	return getMessagePayloadLimitState(message, limit);
}
