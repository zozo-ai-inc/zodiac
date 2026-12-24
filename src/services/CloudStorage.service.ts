/**
 * The user's library in the cloud: chats in CloudChats.service.ts, personas in CloudPersonas.service.ts and settings in
 * CloudSettings.service.ts, all encrypted on this device.
 *
 * A change the user makes that cannot be uploaded is kept on the device, encrypted, and counts as saved. Deletes and
 * imports are not: they fail, and the user can repeat them.
 */
import type { DbChat } from "../types/Chat";
import type { ImportOutcome, LibraryStorage } from "../types/LibraryStorage";
import { getSyncStatus, isSyncActive } from "./CloudAccount.service";
import * as cloudChats from "./CloudChats.service";
import * as cloudPersonas from "./CloudPersonas.service";
import * as cloudSettings from "./CloudSettings.service";
import * as pendingSaves from "./PendingSaves.service";

/** How many changes wait to be uploaded. */
export function getPendingChangeCount(): number {
	return pendingSaves.getCount() + (cloudSettings.hasSettingsToUpload() ? 1 : 0);
}

const keepIfFailed = { keepIfFailed: true };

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

	listChats: async () => (isSyncActive() ? await cloudChats.listChats() : []),
	getChat: async (id) => (isSyncActive() ? ((await cloudChats.getChat(id)) ?? undefined) : undefined),
	loadMessages: async (chatId, options) =>
		isSyncActive() ? await cloudChats.loadMessages(chatId, options) : { messages: [], older: null },
	loadCompleteMessages: cloudChats.loadCompleteMessages,
	getLastPosition: async (chatId) => (await cloudChats.loadMessages(chatId, { limit: 1 })).messages.at(-1)?.position,
	createChat: (chat) => cloudChats.createChat(chat, keepIfFailed),
	changeChat: (id, change, loaded) => cloudChats.changeChat(id, change, loaded, keepIfFailed),
	deleteChat: cloudChats.deleteChat,

	listPersonas: async () => (isSyncActive() ? await cloudPersonas.listPersonas() : []),
	getPersona: async (id) => (isSyncActive() ? await cloudPersonas.getPersona(id) : undefined),
	savePersona: (persona, options) => cloudPersonas.savePersona(persona, { ...options, ...keepIfFailed }),
	deletePersona: cloudPersonas.deletePersona,

	assertReadyForExport: () => {
		if (!isSyncActive()) throw new Error("Unlock Cloud Sync before exporting.");
		const status = getSyncStatus();
		if (status === "offline") throw new Error("Cloud Sync is offline. Reconnect and sync before exporting.");
		if (status === "syncing") {
			throw new Error("Cloud Sync is still syncing. Wait for it to finish before exporting.");
		}
		if (status === "error") throw new Error("Cloud Sync has an error. Resolve it before exporting.");
		if (getPendingChangeCount() > 0) {
			throw new Error("Cloud Sync has pending changes. Sync them before exporting.");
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
				outcome.errors.push("Failed to import settings to Cloud Sync.");
			}
			onProgress?.(++completed, total, "Importing settings…");
		}
		return outcome;
	}
};
