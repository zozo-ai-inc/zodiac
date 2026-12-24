/**
 * Cloud Sync service — orchestrates encrypted data synchronization
 * between local IndexedDB and Supabase for Pro/Max users.
 *
 * Architecture:
 * - Chats are read from and written to the cloud directly, message by message (CloudChats.service.ts)
 * - Write-through: every local persona mutation pushes an encrypted copy to Supabase
 * - Pull-on-login: on session start, pull remote personas and settings and merge them into this device's
 * - Retries: changes to chats and personas that failed to upload are kept encrypted (PendingSaves.service.ts) and
 *   retried after unlocking, on reconnect, and every minute until they are uploaded. Failed settings pushes are too.
 * - E2EE: all data is encrypted client-side with AES-256-GCM before upload
 *
 * This service never reads or writes plaintext data to Supabase.
 * The encryption key lives in memory only (Crypto.service.ts).
 */

import { supabase, getCurrentUser, getSubscriptionTier, getUserSubscription } from "./Supabase.service";
import * as crypto from "./Crypto.service";
import * as blobStore from "./BlobStore.service";
import * as cloudChats from "./CloudChats.service";
import * as localChats from "./LocalChats.service";
import * as pendingSaves from "./PendingSaves.service";
import * as toastService from "./Toast.service";
import { db } from "./Db.service";
import { dispatchAppEvent } from "../events";
import type { SyncStatus } from "../events";
import type { ToastOptions } from "../types/Toast";
import type { ChatMessage } from "../types/ChatMessage";
import type { EncryptedRow, PendingPersonaSave } from "../types/PendingSave";
import type { DbPersonality } from "../types/Personality";
import type { SubscriptionTier, UserSubscription } from "../types/Supabase";
import { runExclusively } from "../utils/exclusive";
import { base64Size } from "../utils/messageContent";
import { SETTINGS_STORAGE_KEYS, SYNCABLE_SETTINGS_KEYS } from "../constants/SettingsStorageKeys";

// ── Types ──────────────────────────────────────────────────────────────────

export interface SyncPreferences {
	syncEnabled: boolean;
	encryptionSalt: Uint8Array | null;
	keyVerification: Uint8Array | null;
	keyVerificationIv: Uint8Array | null;
}

export interface EnableSyncOptions {
	strategy?: "push-local" | "pull-remote";
}

/** `message` is shown to the user as is, so it always says what happened to their data. */
export type SyncActionResult = { ok: true } | { ok: false; message: string };

export interface SyncQuota {
	usedBytes: number;
	quotaBytes: number;
}

export interface LegacyMediaMigrationProgress {
	totalChats: number;
	scannedChats: number;
	message: string;
}

// ── State ──────────────────────────────────────────────────────────────────

let syncStatus: SyncStatus = "idle";
let hasUnsyncedSettings = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let syncPrefsCache: SyncPreferences | null = null;
let suppressSyncHooksDepth = 0;
/**
 * Set while setupSync uploads. Sync still counts as off for the rest of the app until that upload has finished, so
 * anything written meanwhile lands in IndexedDB, where a failed setup leaves it untouched.
 */
let setupUpload: { localDataChanged: boolean; quotaExceeded: boolean } | null = null;

const SYNC_PROMPT_SEEN_KEY = "zodiac-sync-prompt-seen";
/** Versions up to v1.8.19 list every failed operation here, but only settings can be retried from such an entry. */
const UNSYNCED_SETTINGS_KEY = "zodiac-sync-offline-queue";
const LEGACY_MEDIA_MIGRATION_COMPLETION_VALUE = "true";
const RETRY_INTERVAL_MS = 60_000;
const PERSONAS_LOCK = "zodiac-synced-personas";
const QUOTA_TOAST_DEDUP_MS = 30_000;
export const SETTINGS_PUSH_DEBOUNCE_MS = 2_000;
/** AES-GCM tag plus IV, stored with every encrypted row and counted against the quota. */
const ENCRYPTION_OVERHEAD_BYTES = 28;
/** Client-side page size for reading personas from Supabase. Independent of
 *  the server-side PostgREST max-rows setting (typically 1000 on hosted
 *  Supabase). Cursor-based paging handles lower server caps safely. */
const READ_PAGE_SIZE = 500;
let quotaToastShownAt = 0;
let keptToastShownAt = 0;
let settingsPushTimer: ReturnType<typeof setTimeout> | null = null;
let settingsPushInFlight = false;
let settingsPushPending = false;
let settingsPushPendingLabel = "settings";

function areSyncHooksSuppressed(): boolean {
	return suppressSyncHooksDepth > 0;
}

async function withSyncHooksSuppressed<T>(task: () => Promise<T>): Promise<T> {
	suppressSyncHooksDepth++;
	try {
		return await task();
	} finally {
		suppressSyncHooksDepth = Math.max(0, suppressSyncHooksDepth - 1);
	}
}

// ── Status management ──────────────────────────────────────────────────────

function setSyncStatus(status: SyncStatus, error?: string) {
	syncStatus = status;
	dispatchAppEvent("sync-state-changed", { status, error });
}

export function getSyncStatus(): SyncStatus {
	return syncStatus;
}

export function getPendingSyncOperationCount(): number {
	return pendingSaves.getCount() + (hasUnsyncedSettings ? 1 : 0);
}

// ── Sync prompt tracking ───────────────────────────────────────────────────

export function hasSeenSyncPrompt(): boolean {
	return localStorage.getItem(SYNC_PROMPT_SEEN_KEY) === "true";
}

export function markSyncPromptSeen(): void {
	localStorage.setItem(SYNC_PROMPT_SEEN_KEY, "true");
}

function isLegacyMediaMigrationMarkedComplete(): boolean {
	return (
		localStorage.getItem(SETTINGS_STORAGE_KEYS.CLOUD_MEDIA_MIGRATION_V1_DONE) ===
		LEGACY_MEDIA_MIGRATION_COMPLETION_VALUE
	);
}

function markLegacyMediaMigrationCompleteLocally(): void {
	localStorage.setItem(SETTINGS_STORAGE_KEYS.CLOUD_MEDIA_MIGRATION_V1_DONE, LEGACY_MEDIA_MIGRATION_COMPLETION_VALUE);
}

export async function hasCompletedLegacyMediaMigration(): Promise<boolean> {
	if (isLegacyMediaMigrationMarkedComplete()) {
		return true;
	}

	// If this flag came from another device via synced settings, apply it once
	// before deciding whether to show the migration modal.
	await applySyncedSettingsToLocalStorage();
	return isLegacyMediaMigrationMarkedComplete();
}

function setUnsyncedSettings(value: boolean): void {
	// A setup that fails is undone and starts over, so it leaves nothing to retry.
	if (setupUpload) return;
	hasUnsyncedSettings = value;
	if (value) {
		localStorage.setItem(UNSYNCED_SETTINGS_KEY, JSON.stringify(["settings"]));
		scheduleRetry();
	} else {
		localStorage.removeItem(UNSYNCED_SETTINGS_KEY);
	}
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
	scheduleRetry();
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

function formatBytes(bytes: number): string {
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

// ── First-time setup ───────────────────────────────────────────────────────

/**
 * The least space the local chats and personas can take up in the cloud. Media is counted at its raw size, although
 * small files are uploaded as larger base64 text, so setup is only refused when the data clearly does not fit.
 */
async function estimateLocalUploadBytes(): Promise<number> {
	let total = 0;
	const addRow = (value: unknown) => {
		const text = JSON.stringify(value, (key, field: unknown) => {
			if (field instanceof Blob) {
				total += field.size;
				return undefined;
			}
			// Media is in "base64" in chats this version has not converted yet, and in "data" otherwise.
			if ((key === "base64" || key === "data") && typeof field === "string") {
				total += base64Size(field);
				return undefined;
			}
			return field;
		});
		total += new TextEncoder().encode(text).byteLength + ENCRYPTION_OVERHEAD_BYTES;
	};

	await db.chats.each(({ content, ...details }) => {
		addRow(details);
		if (Array.isArray(content)) content.forEach(addRow);
	});
	await db.messages.each(({ chatId: _chatId, id: _id, position: _position, ...message }) => addRow(message));
	await db.personalities.each(addRow);
	return total;
}

/** Deletes everything synced for this account, including the encryption material. */
async function purgeRemoteSyncData(): Promise<boolean> {
	const { data, error } = await supabase.functions.invoke("purge-my-sync-data", {
		method: "POST"
	});
	if (error || data?.success !== true) {
		console.error("Failed to purge synced data:", error ?? data);
		return false;
	}
	return true;
}

/**
 * Turns Cloud Sync off again after a failed setup and deletes what it uploaded: the next attempt uses a new key, which
 * could not read those rows. `createdAt` identifies the preferences row of this attempt, so a setup that another
 * device started in the meantime is left alone.
 */
async function undoSetup(userId: string, createdAt: string): Promise<void> {
	syncPrefsCache = null;
	crypto.clearCachedKey();
	blobStore.clearCache();
	cloudChats.clearCache();

	const { data, error } = await supabase
		.from("user_sync_preferences")
		.update({ sync_enabled: false, encryption_salt: null, key_verification: null, key_verification_iv: null })
		.eq("user_id", userId)
		.eq("created_at", createdAt)
		.select("user_id")
		.maybeSingle();
	if (error || !data) {
		console.error("Sync setup: could not undo the upload, the next attempt will clean it up", error);
		return;
	}
	await purgeRemoteSyncData();
}

/**
 * Set up cloud sync for the first time.
 * Called after the user creates their encryption password.
 *
 * The account's preferences row says sync is off until everything has uploaded, so a setup that stops halfway, even
 * because the tab was closed, leaves the user on their local data.
 *
 * 1. Clears what an unfinished setup left behind and checks that the local data fits
 * 2. Derives a key from the password and uploads everything
 * 3. Turns sync on and only then deletes the local copy
 */
export async function setupSync(password: string): Promise<SyncActionResult> {
	const fail = (message: string): SyncActionResult => {
		setSyncStatus("error", message);
		return { ok: false, message };
	};
	const unreachable =
		"Couldn't reach Cloud Sync. Nothing was uploaded, and all your data is still on this device. Please try again.";

	let userId: string;
	let createdAt: string;
	try {
		const user = await getCurrentUser();
		if (!user) return fail("Sign in to set up Cloud Sync.");
		userId = user.id;
		setSyncStatus("syncing");

		const existing = await fetchSyncPreferences({ throwOnError: true });
		if (existing?.encryptionSalt) {
			// A new key would make the data already in the cloud unreadable.
			return fail(
				"Cloud Sync is already set up for this account. Nothing was changed. Reload the page and enter your encryption password."
			);
		}
		// A preferences row without a key belongs to a setup that never finished.
		if (existing && !(await purgeRemoteSyncData())) return fail(unreachable);

		// The database creates the storage quota together with this row.
		const { data: prefs, error } = await supabase
			.from("user_sync_preferences")
			.insert({ user_id: userId, sync_enabled: false })
			.select("created_at")
			.single();
		if (error) {
			console.error("Sync setup: failed to save preferences", error);
			return fail(unreachable);
		}
		createdAt = prefs.created_at;

		const quota = await fetchSyncQuota();
		if (quota) {
			const neededBytes = await estimateLocalUploadBytes();
			const availableBytes = Math.max(0, quota.quotaBytes - quota.usedBytes);
			if (neededBytes > availableBytes) {
				return fail(
					`Your chats and personas need at least ${formatBytes(neededBytes)}, but your cloud storage has ${formatBytes(availableBytes)} available. Nothing was uploaded, Cloud Sync is off, and all your data is still on this device.`
				);
			}
		}
	} catch (err) {
		console.error("Sync setup failed before uploading:", err);
		return fail(unreachable);
	}

	// Converting a chat writes to it, which would look like a change made during the upload.
	await localChats.convertStoredChats();
	const upload = { localDataChanged: false, quotaExceeded: false };
	setupUpload = upload;
	try {
		const salt = crypto.generateSalt();
		const key = await crypto.deriveKey(password, salt);
		const verification = await crypto.createVerification(key);
		crypto.cacheKey(key);

		if (!(await pushAll())) throw new Error("Not everything was uploaded");

		const { data: enabled, error } = await supabase
			.from("user_sync_preferences")
			.update({
				sync_enabled: true,
				encryption_salt: crypto.toHex(salt),
				key_verification: crypto.toHex(verification.ciphertext),
				key_verification_iv: crypto.toHex(verification.iv)
			})
			.eq("user_id", userId)
			.eq("created_at", createdAt)
			.select("user_id")
			.maybeSingle();
		if (error || !enabled) throw error ?? new Error("Another device started setting up Cloud Sync");

		// Checking and deleting in one transaction leaves no gap for a chat to be saved in between and lost.
		await db.transaction("rw", db.chats, db.messages, db.personalities, async () => {
			// The first request only runs once earlier writes have finished, so the check below sees them.
			await db.chats.count();
			if (upload.localDataChanged) throw new Error("Local data changed during the upload");
			syncPrefsCache = {
				syncEnabled: true,
				encryptionSalt: salt,
				keyVerification: verification.ciphertext,
				keyVerificationIv: verification.iv
			};
			await clearAllLocalSyncedData();
		});
	} catch (err) {
		console.error("Sync setup failed:", err);
		await undoSetup(userId, createdAt).catch((undoError) => console.error("Sync setup: undo failed", undoError));
		const outcome = "Cloud Sync is off, and all your data is still on this device.";
		if (upload.quotaExceeded) {
			return fail(`Your cloud storage filled up before everything was uploaded. ${outcome}`);
		}
		const reason = upload.localDataChanged
			? "Your chats or personas changed while they were being uploaded."
			: "Some of your data couldn't be uploaded.";
		return fail(`${reason} ${outcome} Please try again.`);
	} finally {
		setupUpload = null;
	}

	dispatchAppEvent("sync-setup-complete", { enabled: true });
	setSyncStatus("synced");
	return { ok: true };
}

// ── Unlock (returning user) ────────────────────────────────────────────────

/**
 * Unlock sync with the user's encryption password.
 * Called on every new session when sync is enabled.
 *
 * @returns true if the password was correct and sync is now active.
 */
export async function unlock(password: string, options?: { skipFlush?: boolean }): Promise<boolean> {
	const prefs = syncPrefsCache ?? (await fetchSyncPreferences());
	if (!prefs?.syncEnabled || !prefs.encryptionSalt || !prefs.keyVerification || !prefs.keyVerificationIv) {
		return false;
	}

	const key = await crypto.deriveKey(password, prefs.encryptionSalt);
	const valid = await crypto.verifyKey(key, prefs.keyVerification, prefs.keyVerificationIv);

	if (!valid) return false;

	crypto.cacheKey(key);
	setSyncStatus("synced");
	// Counts them, so an export right after unlocking knows that something is missing from the cloud.
	await pendingSaves.list("chat").catch((error) => console.error("Could not read changes that were kept", error));

	// Retried in the background so unlocking stays fast.
	// Skip for final-download flow — writes will fail against write RLS anyway.
	if (!options?.skipFlush) {
		void retryUnsyncedChanges();
	}

	return true;
}

// ── Enable / Disable ───────────────────────────────────────────────────────

/**
 * Disable cloud sync. Data remains on server (encrypted) but syncing stops.
 */
export async function disableSync(options?: { keepLocalCopy?: boolean }): Promise<SyncActionResult> {
	const failed: SyncActionResult = { ok: false, message: "Couldn't turn off Cloud Sync. Please try again." };
	const user = await getCurrentUser();
	if (!user) return failed;

	if (options?.keepLocalCopy) {
		const unsaved = await restoreRemoteDataToLocalUnencrypted();
		if (unsaved) {
			return {
				ok: false,
				message: `${unsaved} couldn't be saved to this device, so Cloud Sync is still on. Please try again.`
			};
		}
	} else {
		await clearAllLocalSyncedData();
	}

	const { error } = await supabase
		.from("user_sync_preferences")
		.update({ sync_enabled: false })
		.eq("user_id", user.id);

	if (error) {
		console.error("Failed to disable sync:", error);
		return failed;
	}

	// They are part of the local copy now. Without one they stay, for when sync is turned on again.
	if (options?.keepLocalCopy) await pendingSaves.clear();
	if (syncPrefsCache) syncPrefsCache.syncEnabled = false;
	crypto.clearCachedKey();
	blobStore.clearCache();
	setSyncStatus("idle");
	dispatchAppEvent("sync-setup-complete", { enabled: false });
	return { ok: true };
}

/**
 * Re-enable sync (user already has encryption material on server).
 * Requires the user to enter their encryption password again.
 */
export async function enableSync(password: string, options?: EnableSyncOptions): Promise<boolean> {
	const prefs = await fetchSyncPreferences();
	if (!prefs?.encryptionSalt || !prefs.keyVerification || !prefs.keyVerificationIv) {
		// No encryption material — needs full setup instead
		return false;
	}

	const key = await crypto.deriveKey(password, prefs.encryptionSalt);
	const valid = await crypto.verifyKey(key, prefs.keyVerification, prefs.keyVerificationIv);
	if (!valid) return false;

	const user = await getCurrentUser();
	if (!user) return false;

	const { error } = await supabase
		.from("user_sync_preferences")
		.update({ sync_enabled: true })
		.eq("user_id", user.id);

	if (error) {
		console.error("Failed to enable sync:", error);
		return false;
	}

	crypto.cacheKey(key);
	if (syncPrefsCache) syncPrefsCache.syncEnabled = true;

	const strategy = options?.strategy ?? "push-local";
	if (strategy === "pull-remote") {
		await pullAll();
	} else {
		// Sync current local data
		await pushAll();
	}

	void retryUnsyncedChanges();
	setSyncStatus("synced");
	dispatchAppEvent("sync-setup-complete", { enabled: true });
	return true;
}

/**
 * Wipe all synced data on the server and reset encryption.
 * Used when the user forgets their encryption password.
 */
export async function wipeRemoteData(options?: { keepLocalCopy?: boolean }): Promise<SyncActionResult> {
	const failed: SyncActionResult = { ok: false, message: "Couldn't delete your cloud data. Please try again." };
	try {
		if (options?.keepLocalCopy) {
			const unsaved = await restoreRemoteDataToLocalUnencrypted();
			if (unsaved) {
				return {
					ok: false,
					message: `${unsaved} couldn't be saved to this device, so nothing was deleted from the cloud. Please try again.`
				};
			}
		} else {
			await clearAllLocalSyncedData();
		}

		if (!(await purgeRemoteSyncData())) return failed;
		// They are part of the local copy if there is one, and without the key they can no longer be read.
		await pendingSaves.clear();

		if (options?.keepLocalCopy) {
			dispatchAppEvent("sync-data-pulled", {});
		}

		crypto.clearCachedKey();
		blobStore.clearCache();
		syncPrefsCache = null;
		setSyncStatus("idle");
		dispatchAppEvent("sync-setup-complete", { enabled: false });
		return { ok: true };
	} catch (err) {
		console.error("Wipe failed:", err);
		return failed;
	}
}

export async function clearAllLocalSyncedData(): Promise<void> {
	await withSyncHooksSuppressed(async () => {
		await localChats.deleteAllChats();
		await db.personalities.clear();
	});
	cloudChats.clearCache();
}

function describeUnsavedItems(noun: string, count: number, titles: string[] = []): string {
	const shown = titles.slice(0, 3).map((title) => `“${title}”`);
	if (titles.length > shown.length) shown.push("…");
	const amount = `${count} ${noun}${count === 1 ? "" : "s"}`;
	return shown.length > 0 ? `${amount} (${shown.join(", ")})` : amount;
}

/**
 * Saves everything in the cloud to this device, unencrypted. Returns null when the local copy is complete, otherwise
 * what is missing from it, worded as the start of a sentence for the user. Media that no longer exists in the cloud
 * does not count as missing, since keeping the cloud copy would not bring it back.
 */
async function restoreRemoteDataToLocalUnencrypted(): Promise<string | null> {
	const everything = "Your synced data";
	const user = await getCurrentUser();
	const key = crypto.getCachedKey();
	if (!user || !key) return everything;

	try {
		return await withSyncHooksSuppressed(async () => {
			const failedChats = await saveCloudChatsLocally();
			const failedPersonas = await pullPersonas(user.id, key);
			const settingsOk = await pullSettings(user.id, key);

			const unsaved: string[] = [];
			if (!failedChats) unsaved.push("your chats");
			else if (failedChats.count > 0) {
				unsaved.push(describeUnsavedItems("chat", failedChats.count, failedChats.titles));
			}
			if (failedPersonas === null) unsaved.push("your personas");
			else if (failedPersonas > 0) unsaved.push(describeUnsavedItems("persona", failedPersonas));
			if (!settingsOk) unsaved.push("your settings");
			if (unsaved.length === 0) return null;

			const text = unsaved.join(" and ");
			return text.charAt(0).toUpperCase() + text.slice(1);
		});
	} catch (error) {
		console.error("restoreRemoteDataToLocalUnencrypted failed:", error);
		return everything;
	}
}

interface SyncedPersonaRow extends EncryptedRow {
	id: string;
	deleted: boolean;
}

/** Every persona row, deleted ones included. Throws when they cannot all be read. */
async function fetchPersonaRows(userId: string): Promise<SyncedPersonaRow[]> {
	const rows: SyncedPersonaRow[] = [];
	while (true) {
		let query = supabase
			.from("user_synced_personas")
			.select("id, encrypted_data, iv, deleted")
			.eq("user_id", userId)
			.order("id", { ascending: true })
			.limit(READ_PAGE_SIZE);
		if (rows.length > 0) query = query.gt("id", rows[rows.length - 1].id);
		const { data, error } = await query;
		if (error) throw new Error(`Failed to read synced personas: ${error.message}`);
		if (data.length === 0) return rows;
		rows.push(...data);
	}
}

const decryptPersona = async (key: CryptoKey, row: EncryptedRow): Promise<DbPersonality> =>
	JSON.parse(await crypto.decrypt(key, crypto.fromHex(row.encrypted_data), crypto.fromHex(row.iv)));

/**
 * Reads all synced personas, with changes on top that wait to be uploaded unless the cloud has a newer version.
 * `failed` counts the ones that could not be decrypted.
 */
async function readPersonas(
	userId: string,
	key: CryptoKey
): Promise<{ personas: DbPersonality[]; deletedIds: string[]; failed: number }> {
	const rows = await fetchPersonaRows(userId);
	const personas = new Map<string, DbPersonality>();
	let failed = 0;
	for (const row of rows.filter((candidate) => !candidate.deleted)) {
		try {
			personas.set(row.id, await decryptPersona(key, row));
		} catch (error) {
			console.error(`Failed to decrypt persona ${row.id}`, error);
			failed++;
		}
	}
	for (const pending of await pendingSaves.list("persona")) {
		const current = personas.get(pending.entityId);
		if (!current && !pending.isNew) continue;
		const changed = await decryptPersona(key, pending);
		if (!current || !isNewer(current, changed)) personas.set(pending.entityId, changed);
	}
	return {
		personas: [...personas.values()],
		deletedIds: rows.filter((row) => row.deleted && !personas.has(row.id)).map((row) => row.id),
		failed
	};
}

const isNewer = (a: DbPersonality, b: DbPersonality) => (Number(a.lastModified) || 0) > (Number(b.lastModified) || 0);

export async function fetchSyncedPersonas(): Promise<DbPersonality[]> {
	if (!isSyncActive()) return [];

	const user = await getCurrentUser();
	const key = crypto.getCachedKey();
	if (!user || !key) return [];

	try {
		return (await readPersonas(user.id, key)).personas;
	} catch (error) {
		console.error("fetchSyncedPersonas failed to read synced personas", error);
		return [];
	}
}

export async function fetchSyncedSettingsObject(): Promise<Record<string, string> | null> {
	if (!isSyncActive()) return null;

	const user = await getCurrentUser();
	const key = crypto.getCachedKey();
	if (!user || !key) return null;

	const { data, error } = await supabase
		.from("user_synced_settings")
		.select("encrypted_data, iv")
		.eq("user_id", user.id)
		.maybeSingle();

	if (error || !data) return null;

	try {
		const plaintext = await crypto.decrypt(key, crypto.fromHex(data.encrypted_data), crypto.fromHex(data.iv));
		return JSON.parse(plaintext) as Record<string, string>;
	} catch (decryptError) {
		console.error("fetchSyncedSettingsObject: failed to decrypt settings", decryptError);
		return null;
	}
}

export async function applySyncedSettingsToLocalStorage(): Promise<boolean> {
	const settings = await fetchSyncedSettingsObject();
	if (!settings) return false;

	for (const [key, value] of Object.entries(settings)) {
		localStorage.setItem(key, value);
	}
	return true;
}

// ── Push operations (local → remote) ───────────────────────────────────────

/**
 * Uploads a persona, replacing the one with its id. With `keepIfFailed`, one that cannot be delivered is kept to be
 * retried and counts as saved; `isNew` says that it does not exist in the cloud yet. Returns whether it was saved.
 */
export async function pushPersona(
	persona: DbPersonality,
	options: { keepIfFailed?: boolean; isNew?: boolean } = {}
): Promise<boolean> {
	if (!canUpload()) return false;
	const key = crypto.getCachedKey()!;
	const user = await getCurrentUser();
	if (!user) return false;

	try {
		const { ciphertext, iv } = await crypto.encrypt(key, JSON.stringify(persona));
		const row: EncryptedRow = { encrypted_data: crypto.toHex(ciphertext), iv: crypto.toHex(iv) };
		return await runExclusively(PERSONAS_LOCK, async () => {
			const { error } = await supabase
				.from("user_synced_personas")
				.upsert({ user_id: user.id, id: persona.id, ...row, deleted: false });
			const [earlier] = (await pendingSaves.list("persona")).filter((save) => save.entityId === persona.id);
			if (!error) {
				if (earlier) await pendingSaves.removeAllOf(persona.id);
				return true;
			}

			console.error("pushPersona failed:", error);
			const isKept =
				!!options.keepIfFailed && (isSyncQuotaExceededError(error) || pendingSaves.isWorthRetrying(error));
			if (!isKept) {
				await notifyIfSyncQuotaExceeded(error);
				return false;
			}
			// Only the latest version is worth uploading.
			if (earlier) await pendingSaves.update({ ...earlier, ...row });
			else await pendingSaves.add("persona", { entityId: persona.id, isNew: !!options.isNew, ...row });
			void notifyChangeKept(error);
			return true;
		});
	} catch (err) {
		console.error("pushPersona error:", err);
		return false;
	}
}

/** Uploads a persona that had to wait. Whatever another device changed later is newer and stays. */
async function retryPersona(userId: string, key: CryptoKey, pending: PendingPersonaSave): Promise<void> {
	const id = pending.entityId;
	const row = { encrypted_data: pending.encrypted_data, iv: pending.iv, deleted: false };
	const { data: current, error: readError } = await supabase
		.from("user_synced_personas")
		.select("encrypted_data, iv, deleted")
		.eq("user_id", userId)
		.eq("id", id)
		.maybeSingle();
	if (readError) return;

	const isSaved = current?.iv === pending.iv;
	const isOutdated = current
		? current.deleted || isNewer(await decryptPersona(key, current), await decryptPersona(key, pending))
		: !pending.isNew;
	if (!isSaved && !isOutdated) {
		const table = supabase.from("user_synced_personas");
		// Naming the version that was just read keeps a change made in between.
		const { data, error } = current
			? await table.update(row).eq("user_id", userId).eq("id", id).eq("iv", current.iv).select("id")
			: await table.insert({ user_id: userId, id, ...row }).select("id");
		if (error || data.length === 0) return;
	}
	await pendingSaves.remove(pending);
	if (!isSaved && isOutdated) notifyChangeRefused("persona-changed");
}

/**
 * Mark a persona as deleted on Supabase (soft delete). A failure is not retried: the user is told, and a delete that
 * runs much later could remove something they went on using.
 */
export async function deleteSyncedPersona(personaId: string): Promise<boolean> {
	if (!isSyncActive()) return false;
	const user = await getCurrentUser();
	if (!user) return false;

	const { error } = await supabase
		.from("user_synced_personas")
		.update({ deleted: true })
		.eq("user_id", user.id)
		.eq("id", personaId);
	if (error) {
		console.error("deleteSyncedPersona failed:", error);
		return false;
	}
	await pendingSaves.removeAllOf(personaId);
	return true;
}

/**
 * Encrypt and push user settings to Supabase.
 */
export async function pushSettings(settings: Record<string, string>): Promise<boolean> {
	if (!canUpload()) return false;
	const key = crypto.getCachedKey()!;
	const user = await getCurrentUser();
	if (!user) return false;

	try {
		const plaintext = JSON.stringify(settings);
		const { ciphertext, iv } = await crypto.encrypt(key, plaintext);

		const { error } = await supabase.from("user_synced_settings").upsert({
			user_id: user.id,
			encrypted_data: crypto.toHex(ciphertext),
			iv: crypto.toHex(iv)
		});

		if (error) {
			console.error("pushSettings failed:", error);
			await notifyIfSyncQuotaExceeded(error);
			setUnsyncedSettings(true);
			return false;
		}

		if (hasUnsyncedSettings) setUnsyncedSettings(false);
		return true;
	} catch (err) {
		console.error("pushSettings error:", err);
		await notifyIfSyncQuotaExceeded(err);
		setUnsyncedSettings(true);
		return false;
	}
}

/**
 * Push ALL local data to Supabase (used on first sync setup or manual "Sync Now").
 * Returns whether everything was uploaded. Setup stops at the first failure, because it then undoes the upload.
 */
export async function pushAll(): Promise<boolean> {
	if (!canUpload()) return false;
	setSyncStatus("syncing");

	let chatFailures = 0;
	let personaFailures = 0;

	try {
		// Push all chats
		for (const chat of await localChats.getAllChatsWithMessages()) {
			try {
				// Setup starts from an empty cloud, so there is nothing to compare with.
				if (setupUpload) await cloudChats.createChat(chat);
				else await cloudChats.uploadChat(chat);
			} catch (error) {
				console.error(`pushAll: failed to upload chat ${chat.id}`, error);
				chatFailures++;
				if (setupUpload) return false;
			}
		}

		// Push all personas
		const personas = await db.personalities.toArray();
		for (const persona of personas) {
			const ok = await pushPersona(persona);
			if (!ok) personaFailures++;
			if (!ok && setupUpload) return false;
		}

		// Push settings
		const settingsOk = await pushCurrentSettings();

		// Update quota once after all uploads rather than per-item
		await fetchSyncQuota();

		if (chatFailures > 0 || personaFailures > 0) {
			const detail = [
				chatFailures && `${chatFailures} chat(s)`,
				personaFailures && `${personaFailures} persona(s)`
			]
				.filter(Boolean)
				.join(", ");
			setSyncStatus("error", `Failed to sync: ${detail}. Check console for details.`);
			console.error(`pushAll: ${detail} failed to sync. Enable DevTools → Console to see the Supabase error.`);
		} else {
			setSyncStatus("synced");
		}
		return chatFailures === 0 && personaFailures === 0 && settingsOk;
	} catch (err) {
		console.error("pushAll failed:", err);
		setSyncStatus("error", String(err));
		return false;
	}
}

/**
 * Gather current settings from localStorage and push them.
 */
export async function pushCurrentSettings(): Promise<boolean> {
	const settings: Record<string, string> = {};
	for (const key of SYNCABLE_SETTINGS_KEYS) {
		const val = localStorage.getItem(key);
		if (val !== null) settings[key] = val;
	}

	return pushSettings(settings);
}

export function queueSettingsPush(options: { label?: string; debounceMs?: number } = {}): void {
	if (!isSyncActive()) return;

	const label = options.label ?? "settings";
	const debounceMs = options.debounceMs ?? 0;
	if (debounceMs > 0) {
		if (settingsPushTimer) clearTimeout(settingsPushTimer);
		settingsPushPendingLabel = label;
		settingsPushTimer = setTimeout(() => {
			settingsPushTimer = null;
			enqueueSettingsPush(label);
		}, debounceMs);
		return;
	}

	if (settingsPushTimer) {
		clearTimeout(settingsPushTimer);
		settingsPushTimer = null;
	}
	enqueueSettingsPush(label);
}

function enqueueSettingsPush(label: string): void {
	settingsPushPending = true;
	settingsPushPendingLabel = label;
	void drainQueuedSettingsPush();
}

async function drainQueuedSettingsPush(): Promise<void> {
	if (settingsPushInFlight) return;

	settingsPushInFlight = true;
	try {
		while (settingsPushPending && isSyncActive()) {
			settingsPushPending = false;
			const label = settingsPushPendingLabel;
			try {
				await pushCurrentSettings();
			} catch (error) {
				console.warn(`Failed to sync ${label}`, error);
			}
		}
	} finally {
		settingsPushInFlight = false;
	}
}

function hasInlineMediaAboveThreshold(message: ChatMessage): boolean {
	return message.content.some((part) => {
		if ("signature" in part && typeof part.signature === "string") {
			if (part.signature.length > blobStore.BLOB_SIZE_THRESHOLD) return true;
		}
		if (part.type === "image") {
			return typeof part.data === "string" && base64Size(part.data) > blobStore.BLOB_SIZE_THRESHOLD;
		}
		return part.type === "file" && part.data instanceof Blob && part.data.size > blobStore.BLOB_SIZE_THRESHOLD;
	});
}

export async function shouldRunLegacyMediaMigration(): Promise<boolean> {
	if (!isSyncActive()) return false;
	return !(await hasCompletedLegacyMediaMigration());
}

/** Moves large media that is still inside synced messages into encrypted storage, by saving those messages again. */
export async function migrateLegacySyncedMediaToBlobs(
	onProgress?: (progress: LegacyMediaMigrationProgress) => void
): Promise<void> {
	if (!isSyncActive()) {
		throw new Error("Cloud sync is not active. Unlock sync before running migration.");
	}
	const chats = await cloudChats.listChats();
	if (!chats) throw new Error("Failed to read synced chats for migration.");

	let failedChats = 0;
	for (const [index, chat] of chats.entries()) {
		onProgress?.({
			totalChats: chats.length,
			scannedChats: index,
			message: `Checking chat ${index + 1} / ${chats.length}…`
		});
		try {
			const { messages } = await cloudChats.loadMessages(chat.id);
			const oversized = messages.filter(hasInlineMediaAboveThreshold);
			if (oversized.length === 0) continue;
			const edit = oversized.map(({ id }) => ({
				id,
				change: (message: ChatMessage) => message,
				onNewerVersion: true
			}));
			const { messages: saved } = await cloudChats.changeChat(chat.id, { edit }, messages, { details: null });
			// Media that could not be uploaded is saved inside its message again.
			if (saved.some(hasInlineMediaAboveThreshold)) failedChats++;
		} catch (error) {
			console.error(`Legacy media migration failed for chat ${chat.id}`, error);
			failedChats++;
		}
	}
	if (failedChats > 0) {
		throw new Error(`Migration completed with ${failedChats} failed chat(s). Please retry.`);
	}

	markLegacyMediaMigrationCompleteLocally();
	await pushCurrentSettings();
	await fetchSyncQuota();
	onProgress?.({ totalChats: chats.length, scannedChats: chats.length, message: "Migration complete." });
}

// ── Pull operations (remote → local) ───────────────────────────────────────

/**
 * Pulls personas and settings into this device's storage, and drops local copies of chats that were deleted in the
 * cloud. Synced chats themselves are read from the cloud when needed.
 */
export async function pullAll(): Promise<void> {
	if (!isSyncActive()) return;
	setSyncStatus("syncing");

	const user = await getCurrentUser();
	const key = crypto.getCachedKey();
	if (!user || !key) {
		setSyncStatus("error", "Not authenticated or key not cached");
		return;
	}

	try {
		await withSyncHooksSuppressed(async () => {
			await pullPersonas(user.id, key);
			await pullSettings(user.id, key);
			for (const row of await cloudChats.fetchChatRows()) {
				if (row.deleted) await localChats.deleteChat(row.id);
			}
		});

		setSyncStatus("synced");
		dispatchAppEvent("sync-data-pulled", {});
	} catch (err) {
		console.error("pullAll failed:", err);
		setSyncStatus("error", String(err));
	}
}

/**
 * Returns how many chats could not be saved locally, with the titles that could still be read, or null when the chat
 * list itself could not be read.
 */
async function saveCloudChatsLocally(): Promise<{ count: number; titles: string[] } | null> {
	const rows = await cloudChats.fetchChatRows().catch((error) => {
		console.error("Failed to read synced chats", error);
		return null;
	});
	if (!rows) return null;

	const failed = { count: 0, titles: [] as string[] };
	for (const row of rows) {
		if (row.deleted) {
			await localChats.deleteChat(row.id);
			continue;
		}
		let title = "";
		try {
			const chat = await cloudChats.readChatRow(row);
			title = chat.title;
			const content = await cloudChats.loadCompleteMessages(row.id, { media: true });
			await localChats.putChats([{ ...chat, content }]);
		} catch (error) {
			console.error(`Failed to save chat ${row.id} to this device`, error);
			failed.count += 1;
			if (title) failed.titles.push(title);
		}
	}
	return failed;
}

/** Returns how many personas could not be saved locally, or null when the list could not be read. */
async function pullPersonas(userId: string, key: CryptoKey): Promise<number | null> {
	const read = await readPersonas(userId, key).catch((error) => {
		console.error("pullPersonas failed to read synced personas", error);
		return null;
	});
	if (!read) return null;

	const now = Date.now();
	await db.personalities.bulkDelete(read.deletedIds);
	await db.personalities.bulkPut(
		read.personas.map((persona) => {
			const dateAdded = typeof persona.dateAdded === "number" ? persona.dateAdded : now;
			const lastModified = typeof persona.lastModified === "number" ? persona.lastModified : dateAdded;
			return { ...persona, dateAdded, lastModified };
		})
	);
	return read.failed;
}

/** Returns false when synced settings exist or might exist but could not be read. */
async function pullSettings(userId: string, key: CryptoKey): Promise<boolean> {
	const { data, error } = await supabase
		.from("user_synced_settings")
		.select("encrypted_data, iv, updated_at")
		.eq("user_id", userId)
		.maybeSingle();

	if (error) return false;
	if (!data) return true;

	try {
		const plaintext = await crypto.decrypt(key, crypto.fromHex(data.encrypted_data), crypto.fromHex(data.iv));
		const settings: Record<string, string> = JSON.parse(plaintext);

		// Merge into localStorage (remote wins)
		for (const [k, v] of Object.entries(settings)) {
			localStorage.setItem(k, v);
		}
		return true;
	} catch (err) {
		console.error("pullSettings: failed to decrypt settings", err);
		return false;
	}
}

// ── Retrying ───────────────────────────────────────────────────────────────

function scheduleRetry(): void {
	retryTimer ??= setTimeout(() => {
		retryTimer = null;
		void retryUnsyncedChanges();
	}, RETRY_INTERVAL_MS);
}

/** Uploads everything that waits to be uploaded. What still cannot be is tried again later. */
async function retryUnsyncedChanges(): Promise<void> {
	if (!isSyncActive()) return;
	const user = await getCurrentUser();
	const key = crypto.getCachedKey();
	if (!user || !key) return;

	try {
		if (hasUnsyncedSettings) await pushCurrentSettings();
		await runExclusively(PERSONAS_LOCK, async () => {
			const pending = await pendingSaves.list("persona");
			for (const save of pending) await retryPersona(user.id, key, save);
			if (pending.length > 0) dispatchAppEvent("synced-personas-changed", {});
		});
		const chatIds = new Set((await pendingSaves.list("chat")).map((save) => save.entityId));
		for (const chatId of chatIds) await cloudChats.retryChat(chatId);
	} catch (error) {
		console.error("Could not upload changes that were kept", error);
	}
	if (getPendingSyncOperationCount() > 0) scheduleRetry();
}

// ── Initialization ─────────────────────────────────────────────────────────

/**
 * Initialize sync service. Called from main.ts.
 *
 * - Loads whether settings still have to be uploaded
 * - Listens for online/offline events
 * - Attaches Dexie table hooks for automatic sync on writes
 */
export function initialize(): void {
	hasUnsyncedSettings = localStorage.getItem(UNSYNCED_SETTINGS_KEY)?.includes('"settings"') ?? false;

	// Online/offline listeners
	window.addEventListener("online", () => void retryUnsyncedChanges());

	window.addEventListener("offline", () => {
		if (syncPrefsCache?.syncEnabled) {
			setSyncStatus("offline");
		}
	});

	// Attach Dexie hooks for automatic sync-on-write.
	// These fire after every local DB mutation, regardless of which service triggered it.
	attachDexieHooks();
}

/**
 * Attach Dexie CRUD hooks so that every local write is automatically
 * pushed to Supabase without modifying every call site.
 */
function attachDexieHooks(): void {
	const noteChangeDuringSetup = () => {
		if (setupUpload) setupUpload.localDataChanged = true;
	};

	// Synced chats are never written to IndexedDB, so chats have nothing to push.
	for (const table of [db.chats, db.messages]) {
		table.hook("creating", noteChangeDuringSetup);
		table.hook("updating", noteChangeDuringSetup);
		table.hook("deleting", noteChangeDuringSetup);
	}

	// ── Personas ───────────────────────────────────────────────────────
	db.personalities.hook("creating", function (_primKey, obj) {
		noteChangeDuringSetup();
		(this as any).onsuccess = () => {
			if (!isSyncActive() || areSyncHooksSuppressed()) return;
			pushPersona(obj as DbPersonality).catch((err) => console.warn("Sync hook (persona create):", err));
		};
	});

	db.personalities.hook("updating", function (_mods, _primKey, obj) {
		noteChangeDuringSetup();
		(this as any).onsuccess = () => {
			if (!isSyncActive() || areSyncHooksSuppressed()) return;
			const updated = { ...obj, ..._mods } as DbPersonality;
			pushPersona(updated).catch((err) => console.warn("Sync hook (persona update):", err));
		};
	});

	db.personalities.hook("deleting", function (primKey) {
		noteChangeDuringSetup();
		(this as any).onsuccess = () => {
			if (!isSyncActive() || areSyncHooksSuppressed()) return;
			deleteSyncedPersona(String(primKey)).catch((err) => console.warn("Sync hook (persona delete):", err));
		};
	});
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

// ── Helpers ────────────────────────────────────────────────────────────────
