/** The user's library in this browser: chats in LocalChats.service.ts, personas in IndexedDB, settings in localStorage. */
import { TAKEOUT_SETTING_KEYS } from "../constants/Takeout";
import type { LibraryStorage } from "../types/LibraryStorage";
import { db } from "./Db.service";
import * as localChats from "./LocalChats.service";

export const deviceStorage: LibraryStorage = {
	kind: "local",
	keepsClosedChats: false,

	listChats: localChats.listChats,
	getChat: localChats.getChatDetails,
	// Reading from disk is quick, so a chat always comes whole.
	loadMessages: async (chatId) => ({ messages: (await localChats.getChat(chatId))?.content ?? [], older: null }),
	loadCompleteMessages: async (chatId, { signal } = {}) => {
		const chat = await localChats.readChat(chatId);
		signal?.throwIfAborted();
		if (!chat) throw new Error("This chat no longer exists.");
		return chat.content;
	},
	getLastPosition: localChats.getLastPosition,
	createChat: async (chat) => {
		await localChats.putChats([chat]);
		return chat.content;
	},
	changeChat: localChats.changeChat,
	deleteChat: localChats.deleteChat,

	listPersonas: () => db.personalities.toArray(),
	getPersona: (id) => db.personalities.get(id),
	savePersona: async (persona) => void (await db.personalities.put(persona)),
	deletePersona: (id) => db.personalities.delete(id),

	assertReadyForExport: () => undefined,
	readSettings: async () => {
		const settings: Record<string, string> = {};
		for (const key of Object.values(TAKEOUT_SETTING_KEYS).flat()) {
			const value = localStorage.getItem(key);
			if (value !== null) settings[key] = value;
		}
		return settings;
	},
	importLibrary: async ({ chats, personas, settings }, onProgress) => {
		onProgress?.(0, chats.length + personas.length, "Restoring data to this browser…");
		const previous = Object.keys(settings).map((key) => [key, localStorage.getItem(key)] as const);
		try {
			await db.transaction("rw", db.chats, db.messages, db.personalities, async () => {
				await db.personalities.bulkPut(personas);
				await localChats.putChats(chats);
				for (const [key, value] of Object.entries(settings)) localStorage.setItem(key, value);
			});
		} catch (error) {
			for (const [key, value] of previous) {
				if (value === null) localStorage.removeItem(key);
				else localStorage.setItem(key, value);
			}
			throw error;
		}
		return { chats, personas, savedSettings: true, errors: [] };
	}
};
