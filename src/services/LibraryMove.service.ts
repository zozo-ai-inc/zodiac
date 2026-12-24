/**
 * Moving the user's library between this device and the cloud. The only code that works with both at once.
 *
 * Every move copies first and deletes, or changes where the app looks, only once the copy is complete. When anything is
 * missing, the library stays where it was and the user is told what could not be moved. Where both places have a chat or
 * persona, they are merged: the later change wins, and nothing is removed.
 */
import { dispatchAppEvent } from "../events";
import type { DbChat } from "../types/Chat";
import type { DbPersonality } from "../types/Personality";
import { mergeChats } from "../utils/mergeChats";
import { base64Size } from "../utils/messageContent";
import {
	fetchCloudPreferences,
	fetchCloudQuota,
	formatBytes,
	getCachedCloudPreferences,
	isCloudStorageOpen,
	isCloudQuotaExceededError,
	setCachedCloudPreferences,
	setCloudStatus,
	setUploadingLibrary
} from "./CloudAccount.service";
import * as cloudChats from "./CloudChats.service";
import * as cloudPersonas from "./CloudPersonas.service";
import * as cloudSettings from "./CloudSettings.service";
import { closeCloudLibrary, getChangeCount, retryWaitingChanges, waitForRunningChanges } from "./CloudStorage.service";
import * as crypto from "./Crypto.service";
import { db } from "./Db.service";
import * as localChats from "./LocalChats.service";
import * as pendingSaves from "./PendingSaves.service";
import { getCurrentUser, supabase } from "./Supabase.service";

/** `message` is shown to the user as is, so it always says what happened to their data. */
export type MoveResult = { ok: true } | { ok: false; message: string };

/** AES-GCM tag plus IV, stored with every encrypted row and counted against the quota. */
const ENCRYPTION_OVERHEAD_BYTES = 28;
/** How often a library that keeps changing is copied again before giving up. */
const MAX_COPY_ROUNDS = 10;

const WRONG_PASSWORD = "Incorrect password. Please try again.";
const STILL_ON_DEVICE = "Cloud Storage is off, and all your data is still on this device.";

// ── To the cloud ────────────────────────────────────────────────────────────

class LibraryChangedError extends Error {}

const readDeviceLibrary = async () => ({
	chats: await localChats.listChats(),
	personas: await db.personalities.toArray()
});

/**
 * Uploads everything on this device, then runs `commit`, and deletes it here once both have succeeded. `onDelete` runs
 * at that moment, when nothing can be saved on this device in between.
 */
async function uploadDeviceLibrary(commit?: () => Promise<void>, onDelete?: () => void): Promise<void> {
	// Converting a chat writes to it, which would look like a change made during the upload.
	await localChats.convertStoredChats();
	const library = await readDeviceLibrary();

	const inCloud = new Set((await cloudChats.fetchChatRows()).filter((row) => !row.deleted).map((row) => row.id));
	for (const { id } of library.chats) {
		const chat = await localChats.readChat(id);
		if (!chat) throw new LibraryChangedError();
		if (inCloud.has(id)) await cloudChats.uploadChat(chat);
		else await cloudChats.createChat(chat);
	}
	const known = new Map((await cloudPersonas.listPersonas()).map((persona) => [persona.id, persona]));
	for (const persona of library.personas) {
		const other = known.get(persona.id);
		if (!other || cloudPersonas.isNewer(persona, other)) await cloudPersonas.savePersona(persona);
	}
	await commit?.();

	// Checking and deleting in one transaction leaves no gap for something to be saved in between and lost.
	await db.transaction("rw", db.chats, db.messages, db.personalities, async () => {
		if (JSON.stringify(await readDeviceLibrary()) !== JSON.stringify(library)) throw new LibraryChangedError();
		onDelete?.();
		await localChats.deleteAllChats();
		await db.personalities.clear();
	});
}

function describeUploadFailure(error: unknown): string {
	if (isCloudQuotaExceededError(error)) return "Your cloud storage filled up before everything was uploaded.";
	if (error instanceof LibraryChangedError) return "Your chats or personas changed while they were being uploaded.";
	return "Some of your data couldn't be uploaded.";
}

/**
 * The least space this device's library can take up in the cloud. Media is counted at its raw size, although small files
 * are uploaded as larger base64 text, so a move is only refused when the library clearly does not fit.
 */
async function estimateUploadBytes(): Promise<number> {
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

/** Deletes everything this account has in the cloud, including the encryption material. */
async function purgeCloudData(): Promise<boolean> {
	const { data, error } = await supabase.functions.invoke("purge-my-sync-data", { method: "POST" });
	if (error || data?.success !== true) {
		console.error("Failed to delete cloud data:", error ?? data);
		return false;
	}
	return true;
}

/**
 * Turns Cloud Storage off again after a failed setup and deletes what it uploaded: the next attempt uses a new key, which
 * could not read those rows. `createdAt` identifies the preferences row of this attempt, so a setup that another
 * device started in the meantime is left alone.
 */
async function undoSetup(userId: string, createdAt: string): Promise<void> {
	setCachedCloudPreferences(null);
	closeCloudLibrary();

	const { data, error } = await supabase
		.from("user_sync_preferences")
		.update({ sync_enabled: false, encryption_salt: null, key_verification: null, key_verification_iv: null })
		.eq("user_id", userId)
		.eq("created_at", createdAt)
		.select("user_id")
		.maybeSingle();
	if (error || !data) {
		console.error("Could not undo the upload, the next attempt will clean it up", error);
		return;
	}
	await purgeCloudData();
}

/**
 * Moves this device's library to an account that has nothing in the cloud yet, encrypted with a new password.
 *
 * The account's preferences row says that its library is on the device until everything has uploaded, so a move that
 * stops halfway, even because the tab was closed, leaves the user where they were.
 */
export async function moveToCloud(password: string): Promise<MoveResult> {
	const fail = (message: string): MoveResult => {
		setCloudStatus("error", message);
		return { ok: false, message };
	};
	const unreachable =
		"Couldn't reach Cloud Storage. Nothing was uploaded, and all your data is still on this device. Please try again.";

	let userId: string;
	let createdAt: string;
	try {
		const user = await getCurrentUser();
		if (!user) return fail("Sign in to set up Cloud Storage.");
		userId = user.id;
		setCloudStatus("busy");

		const existing = await fetchCloudPreferences({ throwOnError: true });
		if (existing?.encryptionSalt) {
			// A new key would make the data already in the cloud unreadable.
			return fail(
				"Cloud Storage is already set up for this account. Nothing was changed. Reload the page and enter your encryption password."
			);
		}
		// A preferences row without a key belongs to a setup that never finished.
		if (existing && !(await purgeCloudData())) return fail(unreachable);

		// The database creates the storage quota together with this row.
		const { data: prefs, error } = await supabase
			.from("user_sync_preferences")
			.insert({ user_id: userId, sync_enabled: false })
			.select("created_at")
			.single();
		if (error) {
			console.error("Failed to save the account's preferences", error);
			return fail(unreachable);
		}
		createdAt = prefs.created_at;

		const quota = await fetchCloudQuota();
		if (quota) {
			const neededBytes = await estimateUploadBytes();
			const availableBytes = Math.max(0, quota.quotaBytes - quota.usedBytes);
			if (neededBytes > availableBytes) {
				return fail(
					`Your chats and personas need at least ${formatBytes(neededBytes)}, but your cloud storage has ${formatBytes(availableBytes)} available. Nothing was uploaded, ${STILL_ON_DEVICE}`
				);
			}
		}
	} catch (error) {
		console.error("Setup failed before uploading:", error);
		return fail(unreachable);
	}

	setUploadingLibrary(true);
	try {
		const salt = crypto.generateSalt();
		const key = await crypto.deriveKey(password, salt);
		const verification = await crypto.createVerification(key);
		crypto.cacheKey(key);

		await uploadDeviceLibrary(
			async () => {
				if (!(await cloudSettings.pushCurrentSettings())) throw new Error("Settings were not uploaded");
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
				if (error || !enabled) throw error ?? new Error("Another device started setting up Cloud Storage");
			},
			() =>
				setCachedCloudPreferences({
					isOn: true,
					encryptionSalt: salt,
					keyVerification: verification.ciphertext,
					keyVerificationIv: verification.iv
				})
		);
	} catch (error) {
		console.error("Setup failed:", error);
		await undoSetup(userId, createdAt).catch((undoError) => console.error("Undoing setup failed", undoError));
		return fail(`${describeUploadFailure(error)} ${STILL_ON_DEVICE} Please try again.`);
	} finally {
		setUploadingLibrary(false);
	}

	setCloudStatus("ready");
	dispatchAppEvent("library-moved", { enabled: true });
	return { ok: true };
}

async function setEnabled(isEnabled: boolean): Promise<void> {
	const user = await getCurrentUser();
	if (!user) throw new Error("Not signed in");
	const { error } = await supabase
		.from("user_sync_preferences")
		.update({ sync_enabled: isEnabled })
		.eq("user_id", user.id);
	if (error) throw error;
}

/**
 * Moves this device's library to an account that already has an encrypted one, and merges the two. When that fails, the
 * cloud stays off. What was uploaded until then stays there, since the next attempt continues with it.
 */
export async function turnOnAgain(password: string): Promise<MoveResult> {
	const prefs = await fetchCloudPreferences();
	if (!prefs?.encryptionSalt || !prefs.keyVerification || !prefs.keyVerificationIv) {
		return { ok: false, message: "Couldn't reach Cloud Storage. Please try again." };
	}
	const key = await crypto.deriveKey(password, prefs.encryptionSalt);
	if (!(await crypto.verifyKey(key, prefs.keyVerification, prefs.keyVerificationIv))) {
		return { ok: false, message: WRONG_PASSWORD };
	}

	setCloudStatus("busy");
	setUploadingLibrary(true);
	let isEnabled = false;
	try {
		crypto.cacheKey(key);
		await uploadDeviceLibrary(
			async () => {
				await setEnabled(true);
				isEnabled = true;
			},
			() => setCachedCloudPreferences({ ...prefs, isOn: true })
		);
	} catch (error) {
		console.error("Turning Cloud Storage on again failed:", error);
		closeCloudLibrary();
		// If this fails too, the next start asks to unlock and then offers to move what is still here.
		if (isEnabled) await setEnabled(false).catch((undo) => console.error("Could not turn it off again", undo));
		const message = `${describeUploadFailure(error)} ${STILL_ON_DEVICE} Please try again.`;
		setCloudStatus("error", message);
		return { ok: false, message };
	} finally {
		setUploadingLibrary(false);
	}

	setCloudStatus("ready");
	if (await cloudSettings.applySyncedSettingsToLocalStorage()) dispatchAppEvent("cloud-settings-applied", {});
	void retryWaitingChanges();
	dispatchAppEvent("library-moved", { enabled: true });
	return { ok: true };
}

// ── A library that is still on the device ───────────────────────────────────

/**
 * How much is on this device although the library is in the cloud: from before it was turned on elsewhere, or from
 * versions that left it behind. Personas the cloud has in the same or a newer version are deleted here instead of
 * counted. Versions up to v1.8.19 copied those to the device, unencrypted.
 */
export async function countLeftOnDevice(): Promise<{ chats: number; personas: number }> {
	const local = await db.personalities.toArray();
	if (local.length > 0) {
		const known = new Map((await cloudPersonas.listPersonas()).map((persona) => [persona.id, persona]));
		const isCopy = (persona: DbPersonality) =>
			known.has(persona.id) && !cloudPersonas.isNewer(persona, known.get(persona.id)!);
		await db.personalities.bulkDelete(local.filter(isCopy).map((persona) => persona.id));
	}
	return { chats: await db.chats.count(), personas: await db.personalities.count() };
}

/** Moves what countLeftOnDevice() found. When that fails, all of it stays on this device. */
export async function moveLeftToCloud(): Promise<MoveResult> {
	setCloudStatus("busy");
	setUploadingLibrary(true);
	try {
		await uploadDeviceLibrary();
		return { ok: true };
	} catch (error) {
		console.error("Moving the rest of the library failed:", error);
		return {
			ok: false,
			message: `${describeUploadFailure(error)} Nothing was deleted from this device. Please try again.`
		};
	} finally {
		setUploadingLibrary(false);
		setCloudStatus("ready");
		dispatchAppEvent("library-moved", { enabled: true });
	}
}

// ── Back to this device ─────────────────────────────────────────────────────

function describeItems(noun: string, count: number, titles: string[] = []): string {
	const shown = titles.slice(0, 3).map((title) => `“${title}”`);
	if (titles.length > shown.length) shown.push("…");
	const amount = `${count} ${noun}${count === 1 ? "" : "s"}`;
	return shown.length > 0 ? `${amount} (${shown.join(", ")})` : amount;
}

interface CloudCopy {
	/**
	 * Saves everything in the cloud to this device, unencrypted, or what changed there since the last time. Returns null
	 * when the copy is complete, and stays so until something else runs. Otherwise what is missing from it, worded as the
	 * start of a sentence for the user. Media that no longer exists in the cloud does not count as missing, since keeping
	 * the cloud's library would not bring it back.
	 */
	update(): Promise<string | null>;
	/** Deletes what was not on this device before. */
	discard(): Promise<void>;
}

function createCloudCopy(): CloudCopy {
	const newChatIds = new Set<string>();
	const newPersonaIds = new Set<string>();
	/** The version of each chat and persona that was handled, so whatever changes in the meantime is copied again. */
	const handled = new Map<string, string>();
	/** Chats that could not be saved, with their titles where those could be read. */
	const failedChats = new Map<string, string>();

	const saveChat = async (chat: DbChat) => {
		const existing = newChatIds.has(chat.id) ? undefined : await localChats.readChat(chat.id);
		await localChats.putChats([existing ? mergeChats(existing, chat) : chat]);
		if (!existing) newChatIds.add(chat.id);
	};
	const savePersona = async (persona: DbPersonality) => {
		const existing = newPersonaIds.has(persona.id) ? undefined : await db.personalities.get(persona.id);
		if (existing && !cloudPersonas.isNewer(persona, existing)) return;
		const now = Date.now();
		const dateAdded = typeof persona.dateAdded === "number" ? persona.dateAdded : now;
		const lastModified = typeof persona.lastModified === "number" ? persona.lastModified : dateAdded;
		await db.personalities.put({ ...persona, dateAdded, lastModified });
		if (!existing) newPersonaIds.add(persona.id);
	};

	/** Copies what changed since the last round. Returns which chats exist, or null when the list cannot be read. */
	const copyChats = async (): Promise<{ ids: string[]; hasChanged: boolean } | null> => {
		const rows = await cloudChats.fetchChatRows().catch((error) => {
			console.error("Failed to read the cloud's chats", error);
			return null;
		});
		if (!rows) return null;
		const present = rows.filter((row) => !row.deleted);
		const changed = present.filter((row) => handled.get(row.id) !== row.iv);
		for (const row of changed) {
			handled.set(row.id, row.iv);
			failedChats.delete(row.id);
			let title = "";
			try {
				const chat = await cloudChats.readChatRow(row);
				title = chat.title;
				await saveChat({ ...chat, content: await cloudChats.loadCompleteMessages(row.id, { media: true }) });
			} catch (error) {
				console.error(`Failed to save chat ${row.id} to this device`, error);
				failedChats.set(row.id, title);
			}
		}
		return { ids: present.map((row) => row.id), hasChanged: changed.length > 0 };
	};

	/** The same for personas. `failed` counts the ones that cannot be read. */
	const copyPersonas = async (): Promise<{ ids: string[]; hasChanged: boolean; failed: number } | null> => {
		const read = await cloudPersonas.readAllPersonas().catch((error) => {
			console.error("Failed to read the cloud's personas", error);
			return null;
		});
		if (!read) return null;
		const changed = read.personas.filter((persona) => handled.get(persona.id) !== JSON.stringify(persona));
		for (const persona of changed) {
			handled.set(persona.id, JSON.stringify(persona));
			await savePersona(persona);
		}
		return { ids: read.personas.map(({ id }) => id), hasChanged: changed.length > 0, failed: read.failed };
	};

	return {
		async update() {
			for (let round = 0; round < MAX_COPY_ROUNDS; round++) {
				await waitForRunningChanges();
				const changeCount = getChangeCount();
				const chats = await copyChats();
				if (!chats) return "Your chats";
				const personas = await copyPersonas();
				if (!personas) return "Your personas";
				if (chats.hasChanged || personas.hasChanged) continue;

				// Deleted in the cloud after they were copied.
				for (const id of newChatIds) if (!chats.ids.includes(id)) await localChats.deleteChat(id);
				for (const id of newPersonaIds) if (!personas.ids.includes(id)) await db.personalities.delete(id);
				if (getChangeCount() !== changeCount) continue;

				const unsaved: string[] = [];
				if (failedChats.size > 0) {
					unsaved.push(describeItems("chat", failedChats.size, [...failedChats.values()].filter(Boolean)));
				}
				if (personas.failed > 0) unsaved.push(describeItems("persona", personas.failed));
				return unsaved.length > 0 ? unsaved.join(" and ") : null;
			}
			return "Your library, which kept changing,";
		},
		async discard() {
			for (const id of newChatIds) await localChats.deleteChat(id);
			await db.personalities.bulkDelete([...newPersonaIds]);
		}
	};
}

async function copySettings(): Promise<string | null> {
	const settings = await cloudSettings.readSettings().catch((error) => {
		console.error("Failed to read the cloud's settings", error);
		return undefined;
	});
	if (settings === undefined) return "Your settings";
	for (const [key, value] of Object.entries(settings ?? {})) localStorage.setItem(key, value);
	return null;
}

/** Why this browser cannot hold the cloud's library, or null when it might. Media can only take more space here. */
async function describeMissingSpace(): Promise<string | null> {
	const [quota, estimate] = await Promise.all([fetchCloudQuota(), navigator.storage?.estimate?.()]);
	if (!quota || estimate?.quota === undefined) return null;
	const availableBytes = Math.max(0, estimate.quota - (estimate.usage ?? 0));
	if (quota.usedBytes <= availableBytes) return null;
	return `Your library takes up ${formatBytes(quota.usedBytes)}, but this browser can only store about ${formatBytes(availableBytes)} more. Nothing was changed.`;
}

/**
 * Moves the library back to this device and turns Cloud Storage off for the account. The encrypted copy stays in the cloud
 * until the user deletes it, because a browser can lose what it stores.
 */
export async function moveToDevice(): Promise<MoveResult> {
	if (!isCloudStorageOpen()) return { ok: false, message: "Unlock Cloud Storage first." };
	const missingSpace = await describeMissingSpace();
	if (missingSpace) return { ok: false, message: missingSpace };

	setCloudStatus("busy");
	const copy = createCloudCopy();
	const isMissing = (what: string) =>
		`${what} couldn't be saved to this device, so Cloud Storage is still on. Please try again.`;
	const run = async (): Promise<string | null> => {
		const unsaved = (await copy.update()) ?? (await copySettings());
		if (unsaved) return isMissing(unsaved);
		try {
			await setEnabled(false);
		} catch (error) {
			console.error("Failed to turn Cloud Storage off:", error);
			return "Couldn't turn off Cloud Storage. Your library is still in the cloud. Please try again.";
		}
		// Whatever was saved while the account was updated.
		const unsavedSince = await copy.update();
		if (!unsavedSince) return null;
		await setEnabled(true).catch((error) => console.error("Could not turn Cloud Storage on again", error));
		return isMissing(unsavedSince);
	};
	const message = await run();
	if (message) {
		// Otherwise an unencrypted part of the library would stay behind, and look like something still to be moved.
		await copy.discard().catch((error) => console.error("Could not delete an incomplete copy", error));
		setCloudStatus("ready");
		return { ok: false, message };
	}

	// At once, so the next change is saved on this device.
	setCachedCloudPreferences({ ...getCachedCloudPreferences()!, isOn: false });
	closeCloudLibrary();
	// They are part of the copy now.
	await pendingSaves.clear();
	setCloudStatus("idle");
	dispatchAppEvent("cloud-settings-applied", {});
	dispatchAppEvent("library-moved", { enabled: false });
	return { ok: true };
}

/**
 * For an account whose subscription ended: saves the library to this device and deletes it from the cloud. What could be
 * saved of an incomplete copy stays, because the cloud's is deleted soon.
 */
export async function downloadAndDelete(): Promise<MoveResult> {
	const unsaved = (await createCloudCopy().update()) ?? (await copySettings());
	if (unsaved) {
		return {
			ok: false,
			message: `${unsaved} couldn't be saved to this device, so nothing was deleted from the cloud. Please try again.`
		};
	}
	const deleted = await deleteCloudData();
	if (deleted.ok) dispatchAppEvent("cloud-settings-applied", {});
	return deleted;
}

/**
 * Deletes everything the account has in the cloud, and its password. Whatever is on this device stays. Also for someone
 * who forgot their password, so it works while the cloud is locked.
 */
export async function deleteCloudData(): Promise<MoveResult> {
	if (!(await purgeCloudData().catch(() => false))) {
		return { ok: false, message: "Couldn't delete your cloud data. Please try again." };
	}
	// Without the key they can no longer be read.
	await pendingSaves.clear();
	setCachedCloudPreferences(null);
	closeCloudLibrary();
	setCloudStatus("idle");
	dispatchAppEvent("library-moved", { enabled: false });
	return { ok: true };
}
