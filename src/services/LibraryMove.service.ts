/**
 * Moving the user's library between this device and the cloud. The only code that works with both at once.
 *
 * Every move copies first and deletes, or changes where the app looks, only once the copy is complete. When anything is
 * missing, the library stays where it was and the user is told what could not be moved. Where both places have a chat or
 * persona, they are merged: the later change wins, and nothing is removed.
 */
import { dispatchAppEvent, onAppEvent } from "../events";
import type { DbChat } from "../types/Chat";
import type { DbPersonality } from "../types/Personality";
import { forEachLimited } from "../utils/forEachLimited";
import { mergeChats } from "../utils/mergeChats";
import { runExclusively } from "../utils/exclusive";
import { base64Size } from "../utils/messageContent";
import {
	type CloudPreferences,
	fetchCloudQuota,
	formatBytes,
	getCachedCloudPreferences,
	isCloudStorageOpen,
	isCloudQuotaExceededError,
	isSameSetup,
	LibraryMovedError,
	notifyLibraryMovedAway,
	readCloudPreferences,
	setCachedCloudPreferences,
	setCloudStatus,
	setMovingLibrary,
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

/** How many chats are moved at a time. Each can hold all of its media in memory, so this is no higher than it helps. */
const CHATS_AT_ONCE = 6;

const MOVE_LOCK = "zodiac-library-move";
const WRONG_PASSWORD = "Incorrect password. Please try again.";
const STILL_ON_DEVICE = "Cloud Storage is off, and all your data is still on this device.";

/**
 * Runs one move at a time, also across the user's tabs, during which nothing else changes where the app looks for the
 * library. A move that fails in a way it does not expect has not deleted anything, since that comes last.
 */
async function runMove(task: () => Promise<MoveResult>): Promise<MoveResult> {
	return await runExclusively(MOVE_LOCK, async () => {
		setMovingLibrary(true);
		try {
			return await task();
		} catch (error) {
			console.error("Moving the library failed:", error);
			setCloudStatus(isCloudStorageOpen() ? "ready" : "idle");
			return { ok: false, message: "Something went wrong. Nothing was deleted. Please try again." };
		} finally {
			setMovingLibrary(false);
		}
	});
}

class AccountChangedError extends Error {}

/** Runs `move` for several chats at a time and tells the user which one it is at. */
async function moveChats<T>(chats: T[], move: (chat: T) => Promise<void>): Promise<void> {
	let done = 0;
	const report = () => {
		if (done < chats.length) dispatchAppEvent("library-move-progress", { current: done + 1, total: chats.length });
	};
	report();
	await forEachLimited(chats, CHATS_AT_ONCE, async (chat) => {
		await move(chat);
		done++;
		report();
	});
}

/**
 * Throws unless the library is still in the cloud and encrypted with the key in memory. Another tab or device can have
 * moved it or set it up again since, and then what is on this device may be the only copy that can be read.
 */
async function assertStillInCloud(): Promise<void> {
	const known = getCachedCloudPreferences();
	const current = await readCloudPreferences();
	if (!isCloudStorageOpen() || !known || !current?.isOn || !isSameSetup(known, current)) {
		throw new AccountChangedError();
	}
}

/** Says in the account where its library is. Throws when that did not work, or the account was set up again since. */
async function setEnabled(prefs: CloudPreferences, isEnabled: boolean): Promise<void> {
	const user = await getCurrentUser();
	if (!user) throw new Error("Not signed in");
	const { data, error } = await supabase
		.from("user_sync_preferences")
		.update({ sync_enabled: isEnabled })
		.eq("user_id", user.id)
		.eq("created_at", prefs.createdAt)
		.select("user_id")
		.maybeSingle();
	if (error) throw error;
	if (!data) throw new AccountChangedError();
}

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

	const readCloudRows = async () =>
		new Map((await cloudChats.fetchChatRows()).filter((row) => !row.deleted).map((row) => [row.id, row]));
	const rows = await readCloudRows();
	await moveChats(library.chats, async (details) => {
		const read = async () => {
			const chat = await localChats.readChat(details.id);
			if (!chat) throw new LibraryChangedError();
			return chat;
		};
		const row = rows.get(details.id);
		if (!row) await cloudChats.createChat(await read());
		else {
			const messageIds = await localChats.listMessageIds(details.id);
			await cloudChats.uploadStoredChat(row, { details, messageIds, read });
		}
	});
	const known = new Map((await cloudPersonas.listPersonas()).map((persona) => [persona.id, persona]));
	for (const persona of library.personas) {
		const other = known.get(persona.id);
		if (!other || cloudPersonas.isNewer(persona, other)) await cloudPersonas.savePersona(persona);
	}
	// A chat that was already there may have been deleted on another device since, and is about to be deleted here.
	const uploaded = await readCloudRows();
	if (library.chats.some(({ id }) => !uploaded.has(id))) throw new AccountChangedError();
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
	if (error instanceof AccountChangedError || error instanceof LibraryMovedError) {
		return "Cloud Storage was changed on another device or in another tab. Reload the page to see how it is now.";
	}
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
export const moveToCloud = (password: string): Promise<MoveResult> => runMove(() => setUp(password));

async function setUp(password: string): Promise<MoveResult> {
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

		const existing = await readCloudPreferences();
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
					createdAt,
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

/**
 * Moves this device's library to an account that already has an encrypted one, and merges the two. When that fails, the
 * cloud stays off. What was uploaded until then stays there, since the next attempt continues with it.
 */
export const turnOnAgain = (password: string): Promise<MoveResult> => runMove(() => mergeIntoCloud(password));

async function mergeIntoCloud(password: string): Promise<MoveResult> {
	const prefs = await readCloudPreferences().catch(() => null);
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
				await setEnabled(prefs, true);
				isEnabled = true;
			},
			() => setCachedCloudPreferences({ ...prefs, isOn: true })
		);
	} catch (error) {
		console.error("Turning Cloud Storage on again failed:", error);
		closeCloudLibrary();
		// Unless another device had turned it on already. If this fails too, the next start asks to unlock and then
		// offers to move what is still here.
		if (isEnabled && !prefs.isOn) {
			await setEnabled(prefs, false).catch((undo) => console.error("Could not turn it off again", undo));
		}
		const outcome = prefs.isOn ? "All your data is still on this device." : STILL_ON_DEVICE;
		const message = `${describeUploadFailure(error)} ${outcome} Please try again.`;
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
	return await runExclusively(MOVE_LOCK, async () => {
		const local = await db.personalities.toArray();
		if (local.length > 0) {
			await assertStillInCloud();
			const known = new Map((await cloudPersonas.listPersonas()).map((persona) => [persona.id, persona]));
			const isCopy = (persona: DbPersonality) =>
				known.has(persona.id) && !cloudPersonas.isNewer(persona, known.get(persona.id)!);
			await db.personalities.bulkDelete(local.filter(isCopy).map((persona) => persona.id));
		}
		return { chats: await db.chats.count(), personas: await db.personalities.count() };
	});
}

/** Moves what countLeftOnDevice() found. When that fails, all of it stays on this device. */
export const moveLeftToCloud = (): Promise<MoveResult> =>
	runMove(async () => {
		setCloudStatus("busy");
		setUploadingLibrary(true);
		try {
			await assertStillInCloud();
			await uploadDeviceLibrary(assertStillInCloud);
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
	});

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
	/** Whether nothing was changed in this tab since the last update. */
	isCurrent(): boolean;
	/** Leaves this device as it was before. */
	discard(): Promise<void>;
}

function createCloudCopy(): CloudCopy {
	const newChatIds = new Set<string>();
	const newPersonaIds = new Set<string>();
	/** Chats and personas this device already had, as they were. */
	const replacedChats = new Map<string, DbChat>();
	const replacedPersonas = new Map<string, DbPersonality>();
	/** The version of each chat and persona that was handled, so whatever changes in the meantime is copied again. */
	const handled = new Map<string, string>();
	/** Chats that could not be saved, with their titles where those could be read. */
	const failedChats = new Map<string, string>();
	const failedPersonaIds = new Set<string>();
	let copiedChangeCount = -1;

	const saveChat = async (chat: DbChat) => {
		const existing = newChatIds.has(chat.id) ? undefined : await localChats.readChat(chat.id);
		if (!existing) newChatIds.add(chat.id);
		else if (!replacedChats.has(chat.id)) replacedChats.set(chat.id, existing);
		await localChats.putChats([existing ? mergeChats(existing, chat) : chat]);
	};
	const savePersona = async (persona: DbPersonality) => {
		const existing = newPersonaIds.has(persona.id) ? undefined : await db.personalities.get(persona.id);
		if (existing && !cloudPersonas.isNewer(persona, existing)) return;
		const now = Date.now();
		const dateAdded = typeof persona.dateAdded === "number" ? persona.dateAdded : now;
		const lastModified = typeof persona.lastModified === "number" ? persona.lastModified : dateAdded;
		if (!existing) newPersonaIds.add(persona.id);
		else if (!replacedPersonas.has(persona.id)) replacedPersonas.set(persona.id, existing);
		await db.personalities.put({ ...persona, dateAdded, lastModified });
	};

	/** Copies what changed since the last round. Returns null when the list cannot be read. */
	const copyChats = async (): Promise<{ count: number; deletedIds: string[]; hasChanged: boolean } | null> => {
		const rows = await cloudChats.fetchChatRows().catch((error) => {
			console.error("Failed to read the cloud's chats", error);
			return null;
		});
		if (!rows) return null;
		// A chat can also move to the new message format without its row's version changing. Read from where its messages
		// were before, it would be missing the ones that changed since.
		const versionOf = (row: cloudChats.ChatRow) => `${row.iv} ${row.message_format}`;
		const changed = rows.filter((row) => !row.deleted && handled.get(row.id) !== versionOf(row));
		await moveChats(changed, async (row) => {
			handled.set(row.id, versionOf(row));
			failedChats.delete(row.id);
			let title = "";
			try {
				const chat = await cloudChats.readChatRow(row);
				title = chat.title;
				const content = await cloudChats.loadCompleteMessages(row.id, { media: true, isRowRead: true });
				await saveChat({ ...chat, content });
			} catch (error) {
				console.error(`Failed to save chat ${row.id} to this device`, error);
				failedChats.set(row.id, title);
			}
		});
		const deletedIds = rows.filter((row) => row.deleted).map((row) => row.id);
		return { count: rows.length, deletedIds, hasChanged: changed.length > 0 };
	};

	/** The same for personas. `unreadable` counts the ones that cannot be decrypted. */
	const copyPersonas = async (): Promise<{
		count: number;
		deletedIds: string[];
		hasChanged: boolean;
		unreadable: number;
	} | null> => {
		const read = await cloudPersonas.readAllPersonas().catch((error) => {
			console.error("Failed to read the cloud's personas", error);
			return null;
		});
		if (!read) return null;
		const changed = read.personas.filter((persona) => handled.get(persona.id) !== JSON.stringify(persona));
		for (const persona of changed) {
			handled.set(persona.id, JSON.stringify(persona));
			failedPersonaIds.delete(persona.id);
			await savePersona(persona).catch((error) => {
				console.error(`Failed to save persona ${persona.id} to this device`, error);
				failedPersonaIds.add(persona.id);
			});
		}
		return {
			count: read.personas.length + read.deletedIds.length + read.failed,
			deletedIds: read.deletedIds,
			hasChanged: changed.length > 0,
			unreadable: read.failed
		};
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
				if (chats.count === 0 && personas.count === 0 && (await isLibraryHidden())) return "Your library";

				// Deleted after they were copied. Anything else that is missing from the lists stays: an account that
				// may not read its library any more gets empty lists instead of an error.
				for (const id of chats.deletedIds) if (newChatIds.has(id)) await localChats.deleteChat(id);
				for (const id of personas.deletedIds) if (newPersonaIds.has(id)) await db.personalities.delete(id);
				if (getChangeCount() !== changeCount) continue;

				copiedChangeCount = changeCount;
				const unsaved: string[] = [];
				if (failedChats.size > 0) {
					unsaved.push(describeItems("chat", failedChats.size, [...failedChats.values()].filter(Boolean)));
				}
				const failedPersonas = failedPersonaIds.size + personas.unreadable;
				if (failedPersonas > 0) unsaved.push(describeItems("persona", failedPersonas));
				return unsaved.length > 0 ? unsaved.join(" and ") : null;
			}
			return "Your library, which kept changing,";
		},
		isCurrent: () => getChangeCount() === copiedChangeCount,
		async discard() {
			for (const id of newChatIds) await localChats.deleteChat(id);
			await db.personalities.bulkDelete([...newPersonaIds]);
			await localChats.putChats([...replacedChats.values()]);
			await db.personalities.bulkPut([...replacedPersonas.values()]);
		}
	};
}

/** Whether an empty list means that the library may not be read, and not that there is nothing in it. */
async function isLibraryHidden(): Promise<boolean> {
	if (await cloudSettings.readSettings().catch(() => null)) return false;
	return (await fetchCloudQuota())?.usedBytes !== 0;
}

async function copySettings(): Promise<string | null> {
	try {
		const settings = await cloudSettings.readSettings();
		for (const [key, value] of Object.entries(settings ?? {})) localStorage.setItem(key, value);
		return null;
	} catch (error) {
		console.error("Failed to save the cloud's settings", error);
		return "Your settings";
	}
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
 * until the user deletes it, because a browser can lose what it stores. Only for an account with a plan: without one the
 * cloud can no longer be read once it is off, and downloadAndDelete() is the way out.
 */
export const moveToDevice = (): Promise<MoveResult> =>
	runMove(async () => {
		const prefs = getCachedCloudPreferences();
		if (!isCloudStorageOpen() || !prefs) return { ok: false, message: "Unlock Cloud Storage first." };
		const missingSpace = await describeMissingSpace();
		if (missingSpace) return { ok: false, message: missingSpace };

		setCloudStatus("busy");
		const copy = createCloudCopy();
		/** Otherwise an unencrypted part of the library would stay behind, and look like something still to be moved. */
		const stayInCloud = async (message: string): Promise<MoveResult> => {
			await copy.discard().catch((error) => console.error("Could not delete an incomplete copy", error));
			setCloudStatus("ready");
			return { ok: false, message };
		};
		const describeMissing = (what: string) =>
			`${what} couldn't be saved to this device, so Cloud Storage is still on. Please try again.`;

		const unsaved = (await copy.update()) ?? (await copySettings());
		if (unsaved) return await stayInCloud(describeMissing(unsaved));

		try {
			await setEnabled(prefs, false);
		} catch (error) {
			console.error("Failed to turn Cloud Storage off:", error);
			const current = await readCloudPreferences().catch(() => undefined);
			if (current?.isOn && isSameSetup(prefs, current)) {
				return await stayInCloud(
					"Couldn't turn off Cloud Storage. Your library is still in the cloud. Please try again."
				);
			}
			if (!current || !isSameSetup(prefs, current)) {
				// It may be off, or set up again elsewhere. Then the copy here is the one the user has.
				setCloudStatus("ready");
				return {
					ok: false,
					message:
						"Couldn't confirm that Cloud Storage was turned off. Your library was saved to this device. Reload the page when you are online."
				};
			}
			// It is off, and only the answer was lost.
		}

		// Another tab or device may have saved something after it was copied and before the cloud was turned off. From then
		// on the database refuses that, so what is there now is all there will be.
		const wasCurrent = copy.isCurrent();
		const unsavedSince = await copy.update();
		// A library that cannot be read at all once it is off says nothing against the copy made before.
		const isComplete = !unsavedSince || (wasCurrent && (await isLibraryHidden()));
		if (unsavedSince && !isComplete) {
			const isOnAgain = await setEnabled(prefs, true).then(
				() => true,
				(error) => {
					console.error("Could not turn Cloud Storage on again", error);
					return false;
				}
			);
			if (isOnAgain) return await stayInCloud(describeMissing(unsavedSince));
			// The account says that the library is here, so it is. That last change is still in the encrypted copy.
		}

		// At once, so the next change is saved on this device.
		setCachedCloudPreferences({ ...prefs, isOn: false });
		closeCloudLibrary();
		// They are part of the copy now.
		if (isComplete) await pendingSaves.clear();
		setCloudStatus("idle");
		dispatchAppEvent("cloud-settings-applied", {});
		dispatchAppEvent("library-moved", { enabled: false });
		return { ok: true };
	});

// ── Moved by another tab or device ──────────────────────────────────────────

/**
 * Makes changes on this device that waited to be uploaded to a library that has moved here since. The ones that belong to
 * a library on another device keep waiting: they are uploaded if it moves back to the cloud.
 */
async function bringWaitingChanges(): Promise<void> {
	for (const save of await pendingSaves.list("chat")) {
		try {
			const { change, newChat } = await cloudChats.readPendingSave(save);
			if (newChat) await localChats.putChats([newChat]);
			else if (await localChats.getChatDetails(save.entityId)) {
				await localChats.changeChat(save.entityId, change, []);
			} else continue;
			await pendingSaves.remove(save);
		} catch (error) {
			console.error(`Could not save a waiting change to chat ${save.entityId} on this device`, error);
		}
	}
	const key = crypto.getCachedKey();
	for (const save of key ? await pendingSaves.list("persona") : []) {
		try {
			const persona = await cloudPersonas.decryptPersona(key!, save);
			const existing = await db.personalities.get(save.entityId);
			if (!existing && !save.isNew) continue;
			if (!existing || !cloudPersonas.isNewer(existing, persona)) await db.personalities.put(persona);
			await pendingSaves.remove(save);
		} catch (error) {
			console.error(`Could not save waiting persona ${save.entityId} on this device`, error);
		}
	}
}

/**
 * Goes by where the account says the library is, after the cloud refused a change because it is not there any more. Waits
 * for a move in another tab first, which can still fail and turn the cloud on again. Returns whether this tab has left
 * the cloud, and "library-moved" is to be dispatched once the change is made.
 */
export async function followMovedLibrary(): Promise<boolean> {
	return await runExclusively(MOVE_LOCK, async () => {
		const known = getCachedCloudPreferences();
		// This tab moved it itself, or another change found out before.
		if (!known?.isOn) return false;
		const current = await readCloudPreferences();
		if (current?.isOn) {
			if (!isSameSetup(known, current)) {
				// It has to be unlocked with its new password.
				closeCloudLibrary();
				setCachedCloudPreferences(current);
				setCloudStatus("idle");
			}
			return false;
		}
		if (isCloudStorageOpen()) await bringWaitingChanges();
		setCachedCloudPreferences(current);
		closeCloudLibrary();
		setCloudStatus("idle");
		notifyLibraryMovedAway();
		return true;
	});
}

/** Called once at startup. */
export function initialize(): void {
	onAppEvent("cloud-library-gone", () => {
		followMovedLibrary().then(
			(hasLeft) => hasLeft && dispatchAppEvent("library-moved", { enabled: false }),
			(error) => console.error("Could not find out where the library is", error)
		);
	});
}

/**
 * For an account whose subscription ended: saves the library to this device and deletes it from the cloud. What could be
 * saved of an incomplete copy stays, because the cloud's is deleted soon.
 */
export const downloadAndDelete = (): Promise<MoveResult> =>
	runMove(async () => {
		const copy = createCloudCopy();
		let unsaved = (await copy.update()) ?? (await copySettings());
		if (!unsaved && !copy.isCurrent()) unsaved = await copy.update();
		if (unsaved) {
			return {
				ok: false,
				message: `${unsaved} couldn't be saved to this device, so nothing was deleted from the cloud. Please try again.`
			};
		}
		const deleted = await deleteFromCloud();
		if (deleted.ok) dispatchAppEvent("cloud-settings-applied", {});
		return deleted;
	});

/**
 * Deletes everything the account has in the cloud, and its password. Whatever is on this device stays. Also for someone
 * who forgot their password, so it works while the cloud is locked.
 */
export const deleteCloudData = (): Promise<MoveResult> => runMove(deleteFromCloud);

async function deleteFromCloud(): Promise<MoveResult> {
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
