/**
 * The user's settings in Cloud Sync: one encrypted row. Settings always stay on the device too, in localStorage, so
 * unlike chats and personas they really are synced.
 */

import { SYNCABLE_SETTINGS_KEYS } from "../constants/SettingsStorageKeys";
import { dispatchAppEvent } from "../events";
import { canUpload, isSyncActive, isUploadingForSetup, notifyIfSyncQuotaExceeded } from "./CloudAccount.service";
import * as crypto from "./Crypto.service";
import { getCurrentUser, supabase } from "./Supabase.service";

/** Versions up to v1.8.19 list every failed operation here, but only settings can be retried from such an entry. */
const UNSYNCED_SETTINGS_KEY = "zodiac-sync-offline-queue";
export const SETTINGS_PUSH_DEBOUNCE_MS = 2_000;

let hasUnsyncedSettings = false;
let settingsPushTimer: ReturnType<typeof setTimeout> | null = null;
let settingsPushInFlight = false;
let settingsPushPending = false;
let settingsPushPendingLabel = "settings";

/** Reads whether an earlier session still has settings to upload. */
export function initialize(): void {
	hasUnsyncedSettings = localStorage.getItem(UNSYNCED_SETTINGS_KEY)?.includes('"settings"') ?? false;
}

export function hasSettingsToUpload(): boolean {
	return hasUnsyncedSettings;
}

function setUnsyncedSettings(value: boolean): void {
	// A setup that fails is undone and starts over, so it leaves nothing to retry.
	if (isUploadingForSetup()) return;
	hasUnsyncedSettings = value;
	if (value) {
		localStorage.setItem(UNSYNCED_SETTINGS_KEY, JSON.stringify(["settings"]));
		dispatchAppEvent("cloud-save-waiting", {});
	} else {
		localStorage.removeItem(UNSYNCED_SETTINGS_KEY);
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

/** Returns false when synced settings exist or might exist but could not be read. */
export async function pullSettings(userId: string, key: CryptoKey): Promise<boolean> {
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
