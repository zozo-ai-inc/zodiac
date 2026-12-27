/**
 * The user's library in the cloud: chats in CloudChats.service.ts, personas in CloudPersonas.service.ts and settings in
 * CloudSettings.service.ts, all encrypted on this device.
 *
 * A change the user makes that cannot be uploaded is kept on the device, encrypted, and counts as saved. Deletes and
 * imports are not: they fail, and the user can repeat them.
 */
import { dispatchAppEvent, onAppEvent } from "../events";
import type { DbChat } from "../types/Chat";
import type { ImportOutcome, LibraryStorage } from "../types/LibraryStorage";
import {
	fetchCloudPreferences,
	getCloudStatus,
	isCloudStorageOn,
	isCloudStorageOpen,
	isLibraryStillInCloud,
	notifyLibraryMovedAway,
	setCachedCloudPreferences,
	setCloudStatus
} from "./CloudAccount.service";
import * as blobStore from "./BlobStore.service";
import * as cloudChats from "./CloudChats.service";
import * as cloudPersonas from "./CloudPersonas.service";
import * as cloudSettings from "./CloudSettings.service";
import * as crypto from "./Crypto.service";
import { deviceStorage } from "./DeviceStorage.service";
import * as pendingSaves from "./PendingSaves.service";

/** How many changes wait to be uploaded. */
export function getPendingChangeCount(): number {
	return pendingSaves.getCount() + (cloudSettings.hasSettingsToUpload() ? 1 : 0);
}

const keepIfFailed = { keepIfFailed: true };

let changeCount = 0;
const running = new Set<Promise<unknown>>();

/** Notes a change to the library, so a move can tell whether what it copied is still all there is. */
async function track<T>(change: Promise<T>): Promise<T> {
	changeCount++;
	running.add(change);
	try {
		return await change;
	} finally {
		running.delete(change);
	}
}

/** Changes made in this tab so far. */
export const getChangeCount = (): number => changeCount;

export async function waitForRunningChanges(): Promise<void> {
	while (running.size > 0) await Promise.allSettled(running);
}

/** Stops using a library that another tab or device moved back, and shows the one on this device. */
function leaveMovedLibrary(): void {
	closeCloudLibrary();
	setCloudStatus("idle");
	notifyLibraryMovedAway();
	dispatchAppEvent("library-moved", { enabled: false });
}

/**
 * Makes a change in the cloud, or on this device when the library has moved back since this tab last looked. The library
 * is here when that was done in another tab of this browser. After a move to another device, what the change is about
 * does not exist here, which `isHere` tells, and the change is refused.
 */
function change<T>(inCloud: () => Promise<T>, onDevice: () => Promise<T>, isHere?: () => Promise<unknown>): Promise<T> {
	const run = async () => {
		const wasOn = isCloudStorageOn();
		if (await isLibraryStillInCloud()) return await inCloud();
		try {
			if (isHere && !(await isHere())) {
				throw new Error(
					"Cloud Storage was turned off in another tab or on another device, and your library is not on this one. This change was not saved."
				);
			}
			return await onDevice();
		} finally {
			// Only now, so that what is shown next includes the change.
			if (wasOn) leaveMovedLibrary();
		}
	};
	return track(run());
}

function personasIn(chat: DbChat): Set<string> {
	const { participantIds = [], rpg, dynamic } = chat.groupChat ?? {};
	return new Set([
		...chat.content.flatMap((message) => message.personalityid ?? []),
		...participantIds,
		...(rpg?.turnOrder ?? []),
		...Object.keys(dynamic?.maxMessageGuardById ?? {})
	]);
}

export const cloudStorage: LibraryStorage = {
	kind: "cloud",
	keepsClosedChats: true,

	listChats: async () => (isCloudStorageOpen() ? await cloudChats.listChats() : []),
	getChat: async (id) => (isCloudStorageOpen() ? ((await cloudChats.getChat(id)) ?? undefined) : undefined),
	loadMessages: async (chatId, options) =>
		isCloudStorageOpen() ? await cloudChats.loadMessages(chatId, options) : { messages: [], older: null },
	loadCompleteMessages: cloudChats.loadCompleteMessages,
	getLastPosition: async (chatId) => (await cloudChats.loadMessages(chatId, { limit: 1 })).messages.at(-1)?.position,
	createChat: (chat) =>
		change(
			() => cloudChats.createChat(chat, keepIfFailed),
			() => deviceStorage.createChat(chat)
		),
	changeChat: (id, changes, loaded) =>
		change(
			() => cloudChats.changeChat(id, changes, loaded, keepIfFailed),
			() => deviceStorage.changeChat(id, changes, loaded),
			() => deviceStorage.getChat(id)
		),
	deleteChat: (id) =>
		change(
			() => cloudChats.deleteChat(id),
			() => deviceStorage.deleteChat(id),
			() => deviceStorage.getChat(id)
		),

	listPersonas: async () => (isCloudStorageOpen() ? await cloudPersonas.listPersonas() : []),
	getPersona: async (id) => (isCloudStorageOpen() ? await cloudPersonas.getPersona(id) : undefined),
	savePersona: (persona, options) =>
		change(
			() => cloudPersonas.savePersona(persona, { ...options, ...keepIfFailed }),
			() => deviceStorage.savePersona(persona),
			async () => options?.isNew || (await deviceStorage.getPersona(persona.id))
		),
	deletePersona: (id) =>
		change(
			() => cloudPersonas.deletePersona(id),
			() => deviceStorage.deletePersona(id),
			() => deviceStorage.getPersona(id)
		),

	assertReadyForExport: () => {
		if (!isCloudStorageOpen()) throw new Error("Unlock Cloud Storage before exporting.");
		const status = getCloudStatus();
		if (status === "offline") throw new Error("You are offline. Reconnect before exporting from Cloud Storage.");
		if (status === "busy") {
			throw new Error("Your library is being moved. Wait for that to finish before exporting.");
		}
		if (status === "error") throw new Error("Cloud Storage has an error. Resolve it before exporting.");
		if (getPendingChangeCount() > 0) {
			throw new Error(
				"Some changes have not been uploaded to Cloud Storage yet. Wait until they are before exporting."
			);
		}
	},
	readSettings: async () => (await cloudSettings.readSettings()) ?? {},

	importLibrary: async ({ chats, personas, settings }, onProgress) => {
		const outcome: ImportOutcome = { chats: [], personas: [], savedSettings: true, errors: [] };
		const hasSettings = Object.keys(settings).length > 0;
		const total = personas.length + chats.length + (hasSettings ? 1 : 0);
		let completed = 0;

		const failedPersonaIds = new Set<string>();
		for (const persona of personas) {
			try {
				await cloudPersonas.savePersona(persona);
				outcome.personas.push(persona);
			} catch (error) {
				console.error(`Failed to import persona ${persona.id}`, error);
				failedPersonaIds.add(persona.id);
				outcome.errors.push(`Failed to import persona “${persona.name || persona.id}”.`);
			}
			onProgress?.(++completed, total, "Importing personas…");
		}

		for (const chat of chats) {
			const name = chat.title || chat.id;
			if ([...personasIn(chat)].some((id) => failedPersonaIds.has(id))) {
				outcome.errors.push(`Chat “${name}” depends on a persona that failed to import.`);
			} else {
				try {
					await cloudChats.uploadChat(chat, { replace: true });
					outcome.chats.push(chat);
				} catch (error) {
					console.error(`Failed to import chat ${chat.id}`, error);
					outcome.errors.push(`Failed to import chat “${name}”.`);
				}
			}
			onProgress?.(++completed, total, "Importing chats…");
		}

		if (hasSettings) {
			const current = await cloudSettings.readSettings().catch(() => undefined);
			outcome.savedSettings =
				current !== undefined && (await cloudSettings.pushSettings({ ...current, ...settings }));
			if (outcome.savedSettings) {
				for (const [key, value] of Object.entries(settings)) localStorage.setItem(key, value);
			} else {
				outcome.errors.push("Failed to import settings to Cloud Storage.");
			}
			onProgress?.(++completed, total, "Importing settings…");
		}
		return outcome;
	}
};

// ── Opening and closing ─────────────────────────────────────────────────────

/**
 * Opens the library with the user's encryption password. Returns false when it is the wrong one, or when the library is
 * not in the cloud any more, which isCloudStorageOn() then says too.
 */
export async function unlock(password: string, options: { skipRetry?: boolean } = {}): Promise<boolean> {
	// Another tab or device may have moved the library since this one asked for the password.
	const prefs = await fetchCloudPreferences();
	if (!prefs?.isOn || !prefs.encryptionSalt || !prefs.keyVerification || !prefs.keyVerificationIv) {
		return false;
	}
	const key = await crypto.deriveKey(password, prefs.encryptionSalt);
	if (!(await crypto.verifyKey(key, prefs.keyVerification, prefs.keyVerificationIv))) return false;

	crypto.cacheKey(key);
	setCloudStatus("ready");
	// Counts them, so an export right after unlocking knows that something is missing from the cloud.
	await pendingSaves.list("chat").catch((error) => console.error("Could not read changes that were kept", error));
	// In the background, so unlocking stays fast. Pointless once the subscription has ended, which refuses writes.
	if (!options.skipRetry) void retryWaitingChanges();
	return true;
}

/** Uploads what waits and forgets what was read, so the next read has what other devices changed. */
export async function refresh(): Promise<void> {
	await retryWaitingChanges();
	cloudPersonas.clearCache();
}

/** Forgets the key and everything it decrypted. */
export function closeCloudLibrary(): void {
	crypto.clearCachedKey();
	blobStore.clearCache();
	cloudChats.clearCache();
	cloudPersonas.clearCache();
}

/** After signing out: the account's library is no longer the one in use. */
export function leaveAccount(): void {
	closeCloudLibrary();
	setCachedCloudPreferences(null);
	setCloudStatus("idle");
}

// ── Retrying ────────────────────────────────────────────────────────────────

const RETRY_INTERVAL_MS = 60_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRetry(): void {
	retryTimer ??= setTimeout(() => {
		retryTimer = null;
		void retryWaitingChanges();
	}, RETRY_INTERVAL_MS);
}

/** Uploads everything that waits to be uploaded. What still cannot be is tried again later. */
export async function retryWaitingChanges(): Promise<void> {
	if (!isCloudStorageOpen()) return;
	try {
		if (!(await isLibraryStillInCloud())) {
			leaveMovedLibrary();
			return;
		}
		if (cloudSettings.hasSettingsToUpload()) await cloudSettings.pushCurrentSettings();
		if ((await cloudPersonas.retryPersonas()) > 0) dispatchAppEvent("cloud-personas-changed", {});
		const chatIds = new Set((await pendingSaves.list("chat")).map((save) => save.entityId));
		for (const chatId of chatIds) await cloudChats.retryChat(chatId);
	} catch (error) {
		console.error("Could not upload changes that were kept", error);
	}
	if (getPendingChangeCount() > 0) scheduleRetry();
}

/** Called once at startup. */
export function initialize(): void {
	cloudSettings.initialize();
	onAppEvent("cloud-save-waiting", scheduleRetry);
	window.addEventListener("online", () => {
		if (getCloudStatus() === "offline") setCloudStatus(isCloudStorageOpen() ? "ready" : "idle");
		void retryWaitingChanges();
	});
	window.addEventListener("offline", () => {
		if (isCloudStorageOn()) setCloudStatus("offline");
	});
}
