/**
 * The account side of Cloud Sync: whether it is on, whether it is unlocked, how much space there is, and what the user
 * is told when a change does not get through.
 *
 * Everything in the cloud is encrypted on this device with AES-256-GCM. The key is derived from the user's encryption
 * password and lives in memory only (Crypto.service.ts), so nothing here ever sends plaintext or the key.
 */

import { supabase, getCurrentUser, getSubscriptionTier, getUserSubscription } from "./Supabase.service";
import * as crypto from "./Crypto.service";
import * as toastService from "./Toast.service";
import { dispatchAppEvent } from "../events";
import type { SyncStatus } from "../events";
import type { ToastOptions } from "../types/Toast";
import type { SubscriptionTier, UserSubscription } from "../types/Supabase";

export interface SyncPreferences {
	syncEnabled: boolean;
	encryptionSalt: Uint8Array | null;
	keyVerification: Uint8Array | null;
	keyVerificationIv: Uint8Array | null;
}

/** `message` is shown to the user as is, so it always says what happened to their data. */
export type SyncActionResult = { ok: true } | { ok: false; message: string };

export interface SyncQuota {
	usedBytes: number;
	quotaBytes: number;
}

// ── State ──────────────────────────────────────────────────────────────────

let syncStatus: SyncStatus = "idle";
let syncPrefsCache: SyncPreferences | null = null;
/**
 * Set while setupSync uploads. Sync still counts as off for the rest of the app until that upload has finished, so
 * anything written meanwhile lands in IndexedDB, where a failed setup leaves it untouched.
 */
let setupUpload: { quotaExceeded: boolean } | null = null;

const SYNC_PROMPT_SEEN_KEY = "zodiac-sync-prompt-seen";
const QUOTA_TOAST_DEDUP_MS = 30_000;
let quotaToastShownAt = 0;
let keptToastShownAt = 0;

// ── Status management ──────────────────────────────────────────────────────

export function setSyncStatus(status: SyncStatus, error?: string) {
	syncStatus = status;
	dispatchAppEvent("sync-state-changed", { status, error });
}

export function getSyncStatus(): SyncStatus {
	return syncStatus;
}

// ── Sync prompt tracking ───────────────────────────────────────────────────

export function hasSeenSyncPrompt(): boolean {
	return localStorage.getItem(SYNC_PROMPT_SEEN_KEY) === "true";
}

export function markSyncPromptSeen(): void {
	localStorage.setItem(SYNC_PROMPT_SEEN_KEY, "true");
}

// ── Preferences ────────────────────────────────────────────────────────────

/**
 * Fetch the user's sync preferences from Supabase.
 * Returns null if no row exists (user never set up sync).
 */
export async function fetchSyncPreferences(options: { throwOnError?: boolean } = {}): Promise<SyncPreferences | null> {
	const user = await getCurrentUser();
	if (!user) return null;

	const { data, error } = await supabase
		.from("user_sync_preferences")
		.select("sync_enabled, encryption_salt, key_verification, key_verification_iv")
		.eq("user_id", user.id)
		.maybeSingle();

	if (error && options.throwOnError) {
		throw new Error("Unable to check whether Cloud Sync is enabled. Reconnect and try importing again.");
	}
	if (error || !data) {
		syncPrefsCache = null;
		return null;
	}

	const prefs: SyncPreferences = {
		syncEnabled: data.sync_enabled,
		encryptionSalt: data.encryption_salt ? crypto.fromHex(data.encryption_salt) : null,
		keyVerification: data.key_verification ? crypto.fromHex(data.key_verification) : null,
		keyVerificationIv: data.key_verification_iv ? crypto.fromHex(data.key_verification_iv) : null
	};
	syncPrefsCache = prefs;
	return prefs;
}

/**
 * Get cached preferences (avoids network call if already fetched).
 */
export function getCachedSyncPreferences(): SyncPreferences | null {
	return syncPrefsCache;
}

/**
 * Check if sync is currently active (enabled + key unlocked).
 */
export function isSyncActive(): boolean {
	return syncPrefsCache?.syncEnabled === true && crypto.isUnlocked();
}

/** Sync also counts as off while setupSync uploads, although it is unlocked then. */
export function canUpload(): boolean {
	return isSyncActive() || (setupUpload !== null && crypto.isUnlocked());
}

export function isOnlineSyncEnabled(): boolean {
	return syncPrefsCache?.syncEnabled === true;
}

export function setCachedSyncPreferences(prefs: SyncPreferences | null): void {
	syncPrefsCache = prefs;
}

export function isUploadingForSetup(): boolean {
	return setupUpload !== null;
}

export function setSetupUpload(upload: { quotaExceeded: boolean } | null): void {
	setupUpload = upload;
}

// ── Quota ──────────────────────────────────────────────────────────────────

/**
 * Fetch the user's storage quota from Supabase.
 *
 * Server-side triggers on both the sync tables and storage.objects
 * (`encrypted-blobs` bucket) keep `storage_used_bytes` up-to-date
 * automatically, so we just read the pre-computed value here.
 */
export async function fetchSyncQuota(): Promise<SyncQuota | null> {
	const user = await getCurrentUser();
	if (!user) return null;

	const { data, error } = await supabase
		.from("user_sync_quotas")
		.select("storage_used_bytes, storage_quota_bytes")
		.eq("user_id", user.id)
		.maybeSingle();

	if (error || !data) return null;

	const quota: SyncQuota = {
		usedBytes: data.storage_used_bytes,
		quotaBytes: data.storage_quota_bytes
	};
	dispatchAppEvent("sync-quota-updated", quota);
	return quota;
}

export function isSyncQuotaExceededError(error: unknown): boolean {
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
export function buildSyncQuotaExceededToastText(quota: SyncQuota | null, isKept: boolean): string {
	const commitText = isKept
		? "Your latest change is kept on this device and will upload once there is space."
		: "Your latest change was not saved to Cloud Sync.";
	if (!quota || quota.quotaBytes <= 0) {
		return `${commitText} Your cloud storage quota is full.`;
	}

	const percent = Math.min(999, Math.round((quota.usedBytes / quota.quotaBytes) * 100));
	return `${commitText} Cloud storage is ${formatBytes(quota.usedBytes)} of ${formatBytes(quota.quotaBytes)} used (${percent}% filled).`;
}

export function buildSyncQuotaExceededToastOptions(
	quota: SyncQuota | null,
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
		title: "Cloud sync storage is full",
		text: buildSyncQuotaExceededToastText(quota, isKept),
		actions
	};
}

async function showSyncQuotaExceededToast(isKept: boolean): Promise<void> {
	const now = Date.now();
	if (now - quotaToastShownAt < QUOTA_TOAST_DEDUP_MS) {
		return;
	}
	quotaToastShownAt = now;

	const [quota, subscription] = await Promise.all([fetchSyncQuota(), getUserSubscription()]);
	const tier = getSubscriptionTier(subscription);
	toastService.warn(buildSyncQuotaExceededToastOptions(quota, tier, isKept));
}

export async function notifyIfSyncQuotaExceeded(error: unknown, isKept = false): Promise<void> {
	if (!isSyncQuotaExceededError(error)) {
		return;
	}
	if (setupUpload) {
		// setupSync reports this itself: the toast describes a lost change, and setup loses nothing.
		setupUpload.quotaExceeded = true;
		return;
	}
	try {
		await showSyncQuotaExceededToast(isKept);
	} catch (toastError) {
		console.error("Failed to show sync quota toast", toastError);
	}
}

/** Tells the user that a change has not reached the cloud but is not lost either, and sees to it being retried. */
export async function notifyChangeKept(error: unknown): Promise<void> {
	dispatchAppEvent("cloud-save-waiting", {});
	if (isSyncQuotaExceededError(error)) {
		await notifyIfSyncQuotaExceeded(error, true);
		return;
	}
	if (Date.now() - keptToastShownAt < QUOTA_TOAST_DEDUP_MS) return;
	keptToastShownAt = Date.now();
	toastService.warn({
		title: "Not uploaded yet",
		text: "Cloud Sync can't be reached. Your changes are kept on this device, encrypted, and will upload when it can."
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
 * Called once a logged-in session is known, with the subscription and sync
 * preferences the caller already fetched. Emits unlock-required if needed.
 */
export type SyncLoginCheckResult = "ready" | "interaction-required";

export function checkSyncOnLogin(
	subscription: UserSubscription | null,
	prefs: SyncPreferences | null
): SyncLoginCheckResult {
	const tier = getSubscriptionTier(subscription);
	if (tier !== "pro" && tier !== "pro_plus" && tier !== "max") {
		// Downgraded users get one final recovery flow:
		// unlock once, restore an unencrypted local copy, then disable/revoke sync.
		if (prefs?.syncEnabled) {
			dispatchAppEvent("sync-unlock-required", { isFirstSetup: false, mode: "final-download" });
			return "interaction-required";
		}
		return "ready";
	}

	if (!prefs) {
		// No preferences row — user has never set up sync.
		// If they haven't seen the prompt yet, show it.
		if (!hasSeenSyncPrompt()) {
			dispatchAppEvent("sync-unlock-required", { isFirstSetup: true, mode: "setup" });
			return "interaction-required";
		}
		return "ready";
	}

	if (!prefs.syncEnabled) {
		// Sync is disabled.
		// Show a one-time invite prompt if the local prompt flag is missing
		// (e.g. fresh browser/device or localStorage was cleared).
		if (!hasSeenSyncPrompt()) {
			const hasEncryptionMaterial =
				!!prefs.encryptionSalt && !!prefs.keyVerification && !!prefs.keyVerificationIv;
			if (hasEncryptionMaterial) {
				dispatchAppEvent("sync-unlock-required", { isFirstSetup: false, mode: "enable" });
			} else {
				dispatchAppEvent("sync-unlock-required", { isFirstSetup: true, mode: "setup" });
			}
			return "interaction-required";
		}
		return "ready";
	}

	// Sync is enabled — they need to enter their encryption password
	if (!crypto.isUnlocked()) {
		dispatchAppEvent("sync-unlock-required", { isFirstSetup: false, mode: "unlock" });
		return "interaction-required";
	}

	return "ready";
}
