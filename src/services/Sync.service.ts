/**
 * Cloud Sync service — moves a user's data between this device and the cloud, and retries what could not be uploaded.
 *
 * - Chats are read from and written to the cloud directly, message by message (CloudChats.service.ts)
 * - Write-through: every local persona mutation pushes an encrypted copy to Supabase
 * - Retries: changes to chats and personas that failed to upload are kept encrypted (PendingSaves.service.ts) and
 *   retried after unlocking, on reconnect, and every minute until they are uploaded. Failed settings pushes are too.
 */

import { supabase, getCurrentUser } from "./Supabase.service";
import * as crypto from "./Crypto.service";
import * as blobStore from "./BlobStore.service";
import {
	canUpload,
	fetchSyncPreferences,
	fetchSyncQuota,
	formatBytes,
	getCachedSyncPreferences,
	isOnlineSyncEnabled,
	isSyncActive,
	setCachedSyncPreferences,
	setSetupUpload,
	setSyncStatus
} from "./CloudAccount.service";
import * as cloudChats from "./CloudChats.service";
import * as cloudPersonas from "./CloudPersonas.service";
import * as cloudSettings from "./CloudSettings.service";
import * as localChats from "./LocalChats.service";
import * as pendingSaves from "./PendingSaves.service";
import { db } from "./Db.service";
import { dispatchAppEvent, onAppEvent } from "../events";
import type { DbPersonality } from "../types/Personality";
import { base64Size } from "../utils/messageContent";

export * from "./CloudAccount.service";
export * from "./CloudMediaMigration.service";
export { deleteSyncedPersona, fetchSyncedPersonas, pushPersona } from "./CloudPersonas.service";
export {
	applySyncedSettingsToLocalStorage,
	fetchSyncedSettingsObject,
	pushCurrentSettings,
	pushSettings,
	queueSettingsPush,
	SETTINGS_PUSH_DEBOUNCE_MS
} from "./CloudSettings.service";

export interface EnableSyncOptions {
	strategy?: "push-local" | "pull-remote";
}

/** `message` is shown to the user as is, so it always says what happened to their data. */
export type SyncActionResult = { ok: true } | { ok: false; message: string };

let retryTimer: ReturnType<typeof setTimeout> | null = null;
let suppressSyncHooksDepth = 0;
/** What setupSync notices while it uploads. */
let setupUpload: { localDataChanged: boolean } | null = null;

const RETRY_INTERVAL_MS = 60_000;
/** AES-GCM tag plus IV, stored with every encrypted row and counted against the quota. */
const ENCRYPTION_OVERHEAD_BYTES = 28;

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

export function getPendingSyncOperationCount(): number {
	return pendingSaves.getCount() + (cloudSettings.hasSettingsToUpload() ? 1 : 0);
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
	setCachedSyncPreferences(null);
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
	setSetupUpload(upload);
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
			setCachedSyncPreferences({
				syncEnabled: true,
				encryptionSalt: salt,
				keyVerification: verification.ciphertext,
				keyVerificationIv: verification.iv
			});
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
		setSetupUpload(null);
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
	const prefs = getCachedSyncPreferences() ?? (await fetchSyncPreferences());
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
	const cached = getCachedSyncPreferences();
	if (cached) setCachedSyncPreferences({ ...cached, syncEnabled: false });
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
	const cached = getCachedSyncPreferences();
	if (cached) setCachedSyncPreferences({ ...cached, syncEnabled: true });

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
		setCachedSyncPreferences(null);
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
			const settingsOk = await cloudSettings.pullSettings(user.id, key);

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
			const ok = await cloudPersonas.pushPersona(persona);
			if (!ok) personaFailures++;
			if (!ok && setupUpload) return false;
		}

		// Push settings
		const settingsOk = await cloudSettings.pushCurrentSettings();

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
			await cloudSettings.pullSettings(user.id, key);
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
	const read = await cloudPersonas.readPersonas(userId, key).catch((error) => {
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
		if (cloudSettings.hasSettingsToUpload()) await cloudSettings.pushCurrentSettings();
		if ((await cloudPersonas.retryPersonas(user.id, key)) > 0) dispatchAppEvent("synced-personas-changed", {});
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
	cloudSettings.initialize();

	onAppEvent("cloud-save-waiting", scheduleRetry);

	// Online/offline listeners
	window.addEventListener("online", () => void retryUnsyncedChanges());

	window.addEventListener("offline", () => {
		if (isOnlineSyncEnabled()) {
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
			cloudPersonas
				.pushPersona(obj as DbPersonality)
				.catch((err) => console.warn("Sync hook (persona create):", err));
		};
	});

	db.personalities.hook("updating", function (_mods, _primKey, obj) {
		noteChangeDuringSetup();
		(this as any).onsuccess = () => {
			if (!isSyncActive() || areSyncHooksSuppressed()) return;
			const updated = { ...obj, ..._mods } as DbPersonality;
			cloudPersonas.pushPersona(updated).catch((err) => console.warn("Sync hook (persona update):", err));
		};
	});

	db.personalities.hook("deleting", function (primKey) {
		noteChangeDuringSetup();
		(this as any).onsuccess = () => {
			if (!isSyncActive() || areSyncHooksSuppressed()) return;
			cloudPersonas
				.deleteSyncedPersona(String(primKey))
				.catch((err) => console.warn("Sync hook (persona delete):", err));
		};
	});
}
