import { describe, expect, it, vi } from "vitest";

vi.mock("../../../src/services/Supabase.service", () => ({
	supabase: {},
	getCurrentUser: vi.fn(),
	getSubscriptionTier: vi.fn(),
	getUserSubscription: vi.fn()
}));

vi.mock("../../../src/services/Crypto.service", () => ({
	isUnlocked: vi.fn(() => false)
}));

vi.mock("../../../src/services/BlobStore.service", () => ({}));

vi.mock("../../../src/services/Toast.service", () => ({
	warn: vi.fn()
}));

vi.mock("../../../src/services/Db.service", () => ({
	db: {}
}));

vi.mock("../../../src/utils/helpers", () => ({
	fileToBase64: vi.fn()
}));

vi.mock("../../../src/events", () => ({
	dispatchAppEvent: vi.fn()
}));

describe("cloud quota errors", () => {
	it("recognizes storage quota failures from thrown errors and Supabase payloads", async () => {
		const { isCloudQuotaExceededError } = await import("../../../src/services/CloudAccount.service");

		expect(isCloudQuotaExceededError(new Error("Storage quota exceeded"))).toBe(true);
		expect(
			isCloudQuotaExceededError({
				message: "trg_enforce_quota_synced_messages failed",
				details: "Storage quota exceeded"
			})
		).toBe(true);
		expect(isCloudQuotaExceededError({ message: "network request failed" })).toBe(false);
	});

	it("builds user-facing quota copy with usage percentage", async () => {
		const { buildCloudQuotaExceededToastText } = await import("../../../src/services/CloudAccount.service");

		const quota = { usedBytes: 9.5 * 1024 * 1024, quotaBytes: 10 * 1024 * 1024 };

		expect(buildCloudQuotaExceededToastText(quota, true)).toBe(
			"Your latest change is kept on this device and will upload once there is space. Cloud storage is 9.5 MB of 10 MB used (95% filled)."
		);
		expect(buildCloudQuotaExceededToastText(quota, false)).toMatch(
			/^Your latest change was not saved to Cloud Storage\./
		);
	});

	it("adds an upgrade action for non-Max subscriptions", async () => {
		const { buildCloudQuotaExceededToastOptions } = await import("../../../src/services/CloudAccount.service");
		const button = document.createElement("button");
		button.id = "btn-show-subscription-options";
		const clickSpy = vi.spyOn(button, "click");
		document.body.appendChild(button);

		const options = buildCloudQuotaExceededToastOptions({ usedBytes: 10, quotaBytes: 10 }, "pro", true);
		await options.actions?.[0]?.onClick(() => {});

		expect(options.title).toBe("Cloud Storage is full");
		expect(options.actions?.[0]?.label).toBe("See upgrade options");
		expect(clickSpy).toHaveBeenCalledOnce();
		expect(buildCloudQuotaExceededToastOptions({ usedBytes: 10, quotaBytes: 10 }, "max", true).actions).toEqual([]);
	});
});
