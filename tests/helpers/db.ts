import Dexie from "dexie";

import type { DbChat } from "../../src/types/Chat";
import type { Db } from "../../src/types/Db";

export async function resetIndexedDb(name = "chatDB"): Promise<void> {
	await Dexie.delete(name);
}

export async function openFreshTestDb() {
	await resetIndexedDb();
	const { setupDB } = await import("../../src/services/Db.service");
	return setupDB();
}

/** A chat as it is in the database, read without the app's own storage code. */
export async function readStoredChat(db: Db, id: string): Promise<DbChat | undefined> {
	const row = await db.chats.get(id);
	if (!row) return undefined;
	const messages = await db.messages.where("[chatId+position]").between([id, -Infinity], [id, Infinity]).toArray();
	return { ...row, content: messages.map(({ chatId: _chatId, ...message }) => message) };
}
