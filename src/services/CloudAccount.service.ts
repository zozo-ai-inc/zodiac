/**
 * The account side of Cloud Storage: whether it is on, whether it is unlocked, how much space there is, and what the user
 * is told when a change does not get through.
 *
 * Everything in the cloud is encrypted on this device with AES-256-GCM. The key is derived from the user's encryption
 * password and lives in memory only (Crypto.service.ts), so nothing here ever sends plaintext or the key.
 */

import { supabase, getCurrentUser, getSubscriptionTier, getUserSubscription } from "./Supabase.service";
import * as crypto from "./Crypto.service";
import * as toastService from "./Toast.service";
import { dispatchAppEvent } from "../events";
import type { CloudStatus } from "../events";
import type { ToastOptions } from "../types/Toast";
import type { SubscriptionTier, UserSubscription } from "../types/Supabase";

export interface CloudPreferences {
	isOn: boolean;
	/** Tells one setup of an account from the next: deleting the cloud data deletes this with it. */
	createdAt: string;
	encryptionSalt: Uint8Array | null;
	keyVerification: Uint8Array | null;
	keyVerificationIv: Uint8Array | null;
}

export interface CloudQuota {
	usedBytes: number;
	quotaBytes: number;
}

// ── State ──────────────────────────────────────────────────────────────────

let cloudStatus: CloudStatus = "idle";
let cachedPreferences: CloudPreferences | null = null;
/**
 * Set while this device's library is uploaded. When it is being moved, the cloud still counts as off for the rest of the
 * app until that has finished, so anything written meanwhile lands on this device, where a failed move leaves it.
 */
let isUploadingLibrary = false;
let isMovingLibrary = false;

const PROMPT_SEEN_KEY = "zodiac-sync-prompt-seen";
const QUOTA_TOAST_DEDUP_MS = 30_000;
let quotaToastShownAt = 0;
let keptToastShownAt = 0;

// ── Status management ──────────────────────────────────────────────────────

export function setCloudStatus(status: CloudStatus, error?: string) {
	cloudStatus = status;
	dispatchAppEvent("cloud-state-changed", { status, error });
}

export function getCloudStatus(): CloudStatus {
	return cloudStatus;
}

// ── First-time offer ───────────────────────────────────────────────────────

export function hasSeenCloudPrompt(): boolean {
	return localStorage.getItem(PROMPT_SEEN_KEY) === "true";
}

export function markCloudPromptSeen(): void {
	localStorage.setItem(PROMPT_SEEN_KEY, "true");
}

// ── Preferences ────────────────────────────────────────────────────────────

/** Reads where the account says the library is, and what is needed to unlock it. Null when it was never in the cloud. */
export async function readCloudPreferences(): Promise<CloudPreferences | null> {
	const user = await getCurrentUser();
	if (!user) return null;

	const { data, error } = await supabase
		.from("user_sync_preferences")
		.select("sync_enabled, created_at, encryption_salt, key_verification, key_verification_iv")
		.eq("user_id", user.id)
		.maybeSingle();
	if (error) throw new Error(`Failed to read the account's preferences: ${error.message}`);
	if (!data) return null;
	return {
		isOn: data.sync_enabled,
		createdAt: data.created_at,
		encryptionSalt: data.encryption_salt ? crypto.fromHex(data.encryption_salt) : null,
		keyVerification: data.key_verification ? crypto.fromHex(data.key_verification) : null,
		keyVerificationIv: data.key_verification_iv ? crypto.fromHex(data.key_verification_iv) : null
	};
}

/**
 * Reads the account's preferences and goes by them from now on. While a move is running it decides that itself. When
 * they cannot be read, the app goes on with what it knew: that is no reason to look for the library somewhere else.
 */
export async function fetchCloudPreferences(
	options: { throwOnError?: boolean } = {}
): Promise<CloudPreferences | null> {
	let prefs: CloudPreferences | null;
	try {
		prefs = await readCloudPreferences();
	} catch (error) {
		console.error("Could not check whether Cloud Storage is on", error);
		if (options.throwOnError) {
			throw new Error("Unable to check whether Cloud Storage is on. Reconnect and try importing again.", {
				cause: error
			});
		}
		return cachedPreferences;
	}
	if (!isMovingLibrary) goBy(prefs);
	return prefs;
}

function goBy(prefs: CloudPreferences | null): void {
	// Set up again on another device, so the key in memory can neither read nor write anything there.
	if (cachedPreferences && !isSameSetup(cachedPreferences, prefs)) crypto.clearCachedKey();
	cachedPreferences = prefs;
}

/**
 * Asks the account whether its library is still in the cloud, since another tab or device can have moved it. To be called
 * before anything is saved there: the cloud also accepts changes to a copy that nobody uses any more.
 */
export async function isLibraryStillInCloud(): Promise<boolean> {
	if (!isCloudStorageOn()) return false;
	// A move in this tab copies what changes while it runs.
	if (isMovingLibrary) return true;
	let prefs: CloudPreferences | null;
	try {
		prefs = await readCloudPreferences();
	} catch (error) {
		// Out of reach, and so is the cloud's library. The change is kept until both can be reached.
		console.warn("Could not check whether the library is still in the cloud", error);
		return true;
	}
	// The cloud data was deleted, or the session ended and the account cannot be read. In the second case the library is
	// still in the cloud, and saving on this device would put a part of it here unencrypted.
	if (!prefs) {
		throw new Error(
			"Couldn't confirm that your library is still in Cloud Storage, so this was not saved. Reload the page and try again."
		);
	}
	if (!isMovingLibrary) goBy(prefs);
	return prefs.isOn;
}

export const isSameSetup = (a: CloudPreferences, b: CloudPreferences | null): boolean =>
	a.createdAt === b?.createdAt && String(a.encryptionSalt) === String(b.encryptionSalt);

/**
 * Get cached preferences (avoids network call if already fetched).
 */
export function getCachedCloudPreferences(): CloudPreferences | null {
	return cachedPreferences;
}

/**
 * Whether the library is in the cloud and can be read: it is on and unlocked.
 */
export function isCloudStorageOpen(): boolean {
	return cachedPreferences?.isOn === true && crypto.isUnlocked();
}

/** The cloud also counts as off while a library is being moved to it, although it is unlocked then. */
export function canUpload(): boolean {
	return isCloudStorageOpen() || (isUploadingLibrary && crypto.isUnlocked());
}

export function isCloudStorageOn(): boolean {
	return cachedPreferences?.isOn === true;
}

export function setCachedCloudPreferences(prefs: CloudPreferences | null): void {
	cachedPreferences = prefs;
}

export function setMovingLibrary(value: boolean): void {
	isMovingLibrary = value;
}

export function setUploadingLibrary(value: boolean): void {
	isUploadingLibrary = value;
}

// ── Quota ──────────────────────────────────────────────────────────────────

/**
 * Fetch the user's storage quota from Supabase.
 *
 * Server-side triggers on both the cloud tables and storage.objects
 * (`encrypted-blobs` bucket) keep `storage_used_bytes` up-to-date
 * automatically, so we just read the pre-computed value here.
 */
export async function fetchCloudQuota(): Promise<CloudQuota | null> {
	const user = await getCurrentUser();
	if (!user) return null;

	const { data, error } = await supabase
		.from("user_sync_quotas")
		.select("storage_used_bytes, storage_quota_bytes")
		.eq("user_id", user.id)
		.maybeSingle();

	if (error || !data) return null;

	const quota: CloudQuota = {
		usedBytes: data.storage_used_bytes,
		quotaBytes: data.storage_quota_bytes
	};
	dispatchAppEvent("cloud-quota-updated", quota);
	return quota;
}

export function isCloudQuotaExceededError(error: unknown): boolean {
	const parts: string[] = [];
	if (error instanceof Error) {
		parts.push(error.message, error.name);
	}
	if (typeof error === "string") {
		parts.push(error);
	}
	if (error && typeof error === "object") {
		const record = error as Record<string, unknown>;
		for (const key of ["message", "details", "hint", "code", "name"]) {
			const value = record[key];
			if (typeof value === "string") {
				parts.push(value);
			}
		}
	}

	const normalized = parts.join(" ").toLowerCase();
	return normalized.includes("quota") && (normalized.includes("storage") || normalized.includes("sync"));
}

/** `isKept` says whether the change waits on this device or was not saved at all. */
export function buildCloudQuotaExceededToastText(quota: CloudQuota | null, isKept: boolean): string {
	const commitText = isKept
		? "Your latest change is kept on this device and will upload once there is space."
		: "Your latest change was not saved to Cloud Storage.";
	if (!quota || quota.quotaBytes <= 0) {
		return `${commitText} Your cloud storage quota is full.`;
	}

	const percent = Math.min(999, Math.round((quota.usedBytes / quota.quotaBytes) * 100));
	return `${commitText} Cloud storage is ${formatBytes(quota.usedBytes)} of ${formatBytes(quota.quotaBytes)} used (${percent}% filled).`;
}

export function buildCloudQuotaExceededToastOptions(
	quota: CloudQuota | null,
	tier: SubscriptionTier,
	isKept: boolean
): Omit<ToastOptions, "severity"> {
	const actions =
		tier === "max"
			? []
			: [
					{
						label: "See upgrade options",
						onClick: () => {
							document.querySelector<HTMLButtonElement>("#btn-show-subscription-options")?.click();
						}
					}
				];

	return {
		title: "Cloud Storage is full",
		text: buildCloudQuotaExceededToastText(quota, isKept),
		actions
	};
}

async function showCloudQuotaExceededToast(isKept: boolean): Promise<void> {
	const now = Date.now();
	if (now - quotaToastShownAt < QUOTA_TOAST_DEDUP_MS) {
		return;
	}
	quotaToastShownAt = now;

	const [quota, subscription] = await Promise.all([fetchCloudQuota(), getUserSubscription()]);
	const tier = getSubscriptionTier(subscription);
	toastService.warn(buildCloudQuotaExceededToastOptions(quota, tier, isKept));
}

export async function notifyIfCloudQuotaExceeded(error: unknown, isKept = false): Promise<void> {
	if (!isCloudQuotaExceededError(error)) {
		return;
	}
	// The move reports this itself: the toast describes a lost change, and a move loses nothing.
	if (isUploadingLibrary) return;
	try {
		await showCloudQuotaExceededToast(isKept);
	} catch (toastError) {
		console.error("Failed to show quota toast", toastError);
	}
}

/** Tells the user that a change has not reached the cloud but is not lost either, and sees to it being retried. */
export async function notifyChangeKept(error: unknown): Promise<void> {
	dispatchAppEvent("cloud-save-waiting", {});
	if (isCloudQuotaExceededError(error)) {
		await notifyIfCloudQuotaExceeded(error, true);
		return;
	}
	if (Date.now() - keptToastShownAt < QUOTA_TOAST_DEDUP_MS) return;
	keptToastShownAt = Date.now();
	toastService.warn({
		title: "Not uploaded yet",
		text: "Cloud Storage can't be reached. Your changes are kept on this device, encrypted, and will upload when it can."
	});
}

export function notifyChangeRefused(reason: "chat-deleted" | "message-changed" | "persona-changed"): void {
	const texts = {
		"chat-deleted": "A chat was deleted on another device, so changes you made to it here were not saved.",
		"message-changed":
			"Something you edited here was changed on another device in the meantime. The newer version was kept.",
		"persona-changed":
			"A persona you edited here was changed or deleted on another device in the meantime. The newer version was kept."
	};
	toastService.warn({ title: "Change not saved", text: texts[reason] });
}

export function notifyLibraryMovedAway(): void {
	toastService.warn({
		title: "Cloud Storage was turned off",
		text: "This was done in another tab or on another device. You now see the chats and personas on this device."
	});
}

export function formatBytes(bytes: number): string {
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = Math.max(0, bytes);
	let unitIndex = 0;
	while (value >= 1024 && unitIndex < units.length - 1) {
		value /= 1024;
		unitIndex++;
	}
	const precision = value >= 10 || unitIndex === 0 ? 0 : 1;
	return `${value.toFixed(precision)} ${units[unitIndex]}`;
}

/**
 * Called once a logged-in session is known, with the subscription and
 * preferences the caller already fetched. Emits unlock-required if needed.
 */
export type CloudLoginCheckResult = "ready" | "interaction-required";

export function checkCloudOnLogin(
	subscription: UserSubscription | null,
	prefs: CloudPreferences | null
): CloudLoginCheckResult {
	const tier = getSubscriptionTier(subscription);
	if (tier !== "pro" && tier !== "pro_plus" && tier !== "max") {
		// Downgraded users get one final recovery flow:
		// unlock once, restore an unencrypted local copy, then delete the cloud's.
		if (prefs?.isOn) {
			dispatchAppEvent("cloud-unlock-required", { isFirstSetup: false, mode: "final-download" });
			return "interaction-required";
		}
		return "ready";
	}

	if (!prefs) {
		// No preferences row — user has never set up Cloud Storage.
		// If they haven't seen the prompt yet, show it.
		if (!hasSeenCloudPrompt()) {
			dispatchAppEvent("cloud-unlock-required", { isFirstSetup: true, mode: "setup" });
			return "interaction-required";
		}
		return "ready";
	}

	if (!prefs.isOn) {
		// It is off.
		// Show a one-time invite prompt if the local prompt flag is missing
		// (e.g. fresh browser/device or localStorage was cleared).
		if (!hasSeenCloudPrompt()) {
			const hasEncryptionMaterial =
				!!prefs.encryptionSalt && !!prefs.keyVerification && !!prefs.keyVerificationIv;
			if (hasEncryptionMaterial) {
				dispatchAppEvent("cloud-unlock-required", { isFirstSetup: false, mode: "enable" });
			} else {
				dispatchAppEvent("cloud-unlock-required", { isFirstSetup: true, mode: "setup" });
			}
			return "interaction-required";
		}
		return "ready";
	}

	// It is on — they need to enter their encryption password
	if (!crypto.isUnlocked()) {
		dispatchAppEvent("cloud-unlock-required", { isFirstSetup: false, mode: "unlock" });
		return "interaction-required";
	}

	return "ready";
}
