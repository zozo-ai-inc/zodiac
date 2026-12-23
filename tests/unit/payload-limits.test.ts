import { describe, expect, it } from "vitest";

import {
	countMessageCharacters,
	getMessagePayloadLimitState,
	getPremiumMessageCharacterLimit,
	MESSAGE_CHARACTER_LIMITS,
	truncateToCharacterLimit
} from "../../src/utils/payloadLimits";

describe("payload limits", () => {
	it("does not limit logged-out, free, or BYOK premium-pref-disabled users", () => {
		expect(getPremiumMessageCharacterLimit("free", true)).toBeNull();
		expect(getPremiumMessageCharacterLimit(null, true)).toBeNull();
		expect(getPremiumMessageCharacterLimit("pro", false)).toBeNull();
		expect(getPremiumMessageCharacterLimit("pro_plus", false)).toBeNull();
		expect(getPremiumMessageCharacterLimit("max", false)).toBeNull();
	});

	it("returns premium endpoint character limits by paid tier", () => {
		expect(MESSAGE_CHARACTER_LIMITS.pro).toBeGreaterThan(0);
		expect(getPremiumMessageCharacterLimit("pro", true)).toBe(MESSAGE_CHARACTER_LIMITS.pro);
		expect(getPremiumMessageCharacterLimit("pro_plus", true)).toBe(MESSAGE_CHARACTER_LIMITS.pro_plus);
		expect(getPremiumMessageCharacterLimit("max", true)).toBe(MESSAGE_CHARACTER_LIMITS.max);
	});

	it("counts unicode code points instead of UTF-16 code units", () => {
		expect(countMessageCharacters("a😀b")).toBe(3);
		expect(truncateToCharacterLimit("a😀b", 2)).toBe("a😀");
	});

	it("marks messages near and over the active limit", () => {
		expect(getMessagePayloadLimitState("x".repeat(3999), 5000)).toMatchObject({
			isNearLimit: false,
			isOverLimit: false,
			remaining: 1001
		});
		expect(getMessagePayloadLimitState("x".repeat(4000), 5000)).toMatchObject({
			isNearLimit: true,
			isOverLimit: false,
			remaining: 1000
		});
		expect(getMessagePayloadLimitState("x".repeat(5001), 5000)).toMatchObject({
			isNearLimit: true,
			isOverLimit: true,
			remaining: 0
		});
		expect(getMessagePayloadLimitState("x".repeat(13999), 15000)).toMatchObject({
			isNearLimit: false,
			isOverLimit: false,
			remaining: 1001
		});
		expect(getMessagePayloadLimitState("x".repeat(14000), 15000)).toMatchObject({
			isNearLimit: true,
			isOverLimit: false,
			remaining: 1000
		});
	});
});
