import type { DbChat } from "../../src/types/Chat";
import type { LibraryStorage } from "../../src/types/LibraryStorage";
import type { DbPersonality } from "../../src/types/Personality";
import { byPosition } from "../../src/utils/messageIds";

/**
 * An in-memory library that behaves like one in the cloud, for tests of what the app does with a library. How the real
 * ones store it is tested in tests/integration/storage/library-storage.test.ts.
 */
export function createFakeStorage() {
	const chats = new Map<string, DbChat>();
	const personas = new Map<string, DbPersonality>();
	const withoutMessages = (chat: DbChat): DbChat => ({ ...chat, content: [] });

	const storage: LibraryStorage = {
		kind: "cloud",
		keepsClosedChats: true,
		listChats: async () => [...chats.values()].map(withoutMessages),
		getChat: async (id) => (chats.has(id) ? withoutMessages(chats.get(id)!) : undefined),
		loadMessages: async (chatId) => ({ messages: chats.get(chatId)?.content ?? [], older: null }),
		loadCompleteMessages: async (chatId) => chats.get(chatId)!.content,
		getLastPosition: async (chatId) => chats.get(chatId)?.content.at(-1)?.position,
		createChat: async (chat) => {
			chats.set(chat.id, chat);
			return chat.content;
		},
		changeChat: async (id, { add = [], edit = [], remove = [], details }) => {
			const chat = chats.get(id)!;
			const messages = new Map(chat.content.map((message) => [message.id, message]));
			const saved = [...add, ...edit.map((entry) => entry.change(messages.get(entry.id)!))];
			for (const message of saved) messages.set(message.id, message);
			for (const messageId of remove) messages.delete(messageId);
			const changed = { ...chat, ...details, content: [...messages.values()].sort(byPosition) };
			chats.set(id, changed);
			return { messages: saved, details: withoutMessages(changed) };
		},
		deleteChat: async (id) => void chats.delete(id),
		listPersonas: async () => [...personas.values()].map((persona) => structuredClone(persona)),
		getPersona: async (id) => structuredClone(personas.get(id)),
		savePersona: async (persona) => void personas.set(persona.id, structuredClone(persona)),
		deletePersona: async (id) => void personas.delete(id),
		assertReadyForExport: () => undefined,
		readSettings: async () => ({}),
		importLibrary: async (library) => {
			for (const chat of library.chats) chats.set(chat.id, chat);
			for (const persona of library.personas) personas.set(persona.id, persona);
			return { chats: library.chats, personas: library.personas, savedSettings: true, errors: [] };
		}
	};
	return { storage, chats, personas };
}

export type FakeStorage = ReturnType<typeof createFakeStorage>;
