/**
 * The user's settings in Cloud Storage: one encrypted row. Settings always stay on the device too, in localStorage, so
 * unlike chats and personas they really are synced.
 */

import { SYNCABLE_SETTINGS_KEYS } from "../constants/SettingsStorageKeys";
import { dispatchAppEvent } from "../events";
import {
	assertLibraryInUse,
	canUpload,
	getOpenLibrary,
	isCloudStorageOpen,
	LibraryMovedError,
	notifyIfCloudQuotaExceeded
} from "./CloudAccount.service";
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
	// A first move to the cloud that fails is undone and starts over, so it leaves nothing to retry.
	if (!isCloudStorageOpen()) return;
	hasUnsyncedSettings = value;
	if (value) {
		localStorage.setItem(UNSYNCED_SETTINGS_KEY, JSON.stringify(["settings"]));
		dispatchAppEvent("cloud-save-waiting", {});
	} else {
		localStorage.removeItem(UNSYNCED_SETTINGS_KEY);
	}
}

/** The settings in the cloud, or null when there are none yet. Throws when they cannot be read. */
export async function readSettings(): Promise<Record<string, string> | null> {
	const user = isCloudStorageOpen() ? await getCurrentUser() : null;
	const key = crypto.getCachedKey();
	if (!user || !key) throw new Error("Cloud Storage is locked. Unlock it and try again.");

	const { data, error } = await supabase
		.from("user_synced_settings")
		.select("encrypted_data, iv")
		.eq("user_id", user.id)
		.maybeSingle();
	if (error) throw new Error(`Failed to read your cloud settings: ${error.message}`);
	if (!data) return null;
	return JSON.parse(await crypto.decrypt(key, crypto.fromHex(data.encrypted_data), crypto.fromHex(data.iv)));
}

/** Replaces this device's settings with the ones in the cloud. Returns whether it did. */
export async function applySyncedSettingsToLocalStorage(): Promise<boolean> {
	const settings = await readSettings().catch((error) => {
		console.error("Could not load settings from the cloud", error);
		return null;
	});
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
	const library = getOpenLibrary();
	const key = crypto.getCachedKey()!;
	const user = await getCurrentUser();
	if (!user) return false;

	try {
		const plaintext = JSON.stringify(settings);
		const { ciphertext, iv } = await crypto.encrypt(key, plaintext);

		const { error } = await supabase.rpc("save_synced_settings", {
			p_encrypted_data: crypto.toHex(ciphertext),
			p_iv: crypto.toHex(iv),
			p_library: library
		});
		assertLibraryInUse(error);

		if (error) {
			console.error("pushSettings failed:", error);
			await notifyIfCloudQuotaExceeded(error);
			setUnsyncedSettings(true);
			return false;
		}

		if (hasUnsyncedSettings) setUnsyncedSettings(false);
		return true;
	} catch (err) {
		if (err instanceof LibraryMovedError) {
			// They are in localStorage, where a library on this device keeps them, so there is nothing left to upload.
			setUnsyncedSettings(false);
			return false;
		}
		console.error("pushSettings error:", err);
		await notifyIfCloudQuotaExceeded(err);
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
	if (!isCloudStorageOpen()) return;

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
		while (settingsPushPending && isCloudStorageOpen()) {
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
