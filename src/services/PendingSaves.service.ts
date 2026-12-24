/**
 * Changes to chats and personas in the cloud that could not be uploaded, kept in IndexedDB until they are.
 *
 * Only what would have been sent is kept: rows that are already encrypted with the user's key. They show as saved in
 * the meantime, because reading from the cloud puts them on top of what the cloud has. CloudStorage.service.ts retries them.
 */
import type { PendingChatSave, PendingPersonaSave, PendingSave } from "../types/PendingSave";
import * as crypto from "./Crypto.service";
import { db } from "./Db.service";
import { getCurrentUser } from "./Supabase.service";
import { getCachedCloudPreferences } from "./CloudAccount.service";

type Kinds = { chat: PendingChatSave; persona: PendingPersonaSave };
type NewSave<K extends keyof Kinds> = Omit<Kinds[K], "id" | "kind" | "userId" | "keyId">;

let count = 0;

/** How many changes wait to be uploaded, as of the last time any was read or written. */
export function getCount(): number {
	return count;
}

/** Whose changes these are and which key they are encrypted with: a new key could neither read nor replace them. */
async function getOwner(): Promise<{ userId: string; keyId: string } | null> {
	const user = await getCurrentUser();
	const salt = getCachedCloudPreferences()?.encryptionSalt;
	return user && salt ? { userId: user.id, keyId: crypto.toHex(salt) } : null;
}

/** In the order they were made. */
export async function list<K extends keyof Kinds>(kind: K, entityId?: string): Promise<Kinds[K][]> {
	const owner = await getOwner();
	if (!owner) return [];
	const saves = (await db.pendingSaves.orderBy("id").toArray()).filter((save) => save.userId === owner.userId);
	const readable = saves.filter((save) => save.keyId === owner.keyId);
	if (readable.length < saves.length) {
		// Cloud Storage was wiped and set up again since, so what these changed is gone.
		await db.pendingSaves.bulkDelete(saves.filter((save) => !readable.includes(save)).map((save) => save.id));
	}
	count = readable.length;
	return readable.filter(
		(save) => save.kind === kind && (entityId === undefined || save.entityId === entityId)
	) as Kinds[K][];
}

export async function add<K extends keyof Kinds>(kind: K, save: NewSave<K>): Promise<void> {
	const owner = await getOwner();
	if (!owner) throw new Error("Cloud Storage is locked. Unlock it and try again.");
	await db.pendingSaves.add({ ...save, ...owner, kind } as unknown as PendingSave);
	count++;
}

export async function update(save: PendingSave): Promise<void> {
	await db.pendingSaves.put(save);
}

export async function remove(save: PendingSave): Promise<void> {
	await db.pendingSaves.delete(save.id);
	count = Math.max(0, count - 1);
}

export async function removeAllOf(entityId: string): Promise<void> {
	count -= await db.pendingSaves.where("entityId").equals(entityId).delete();
}

export async function clear(): Promise<void> {
	await db.pendingSaves.clear();
	count = 0;
}

/** Whether a failed save is worth repeating as it is. One the database refused for good would fail every time. */
export function isWorthRetrying(error: { code?: string; message: string }): boolean {
	// Without a code the answer did not come from the database, so the network or the service failed. With one, these
	// are connection problems, an expired session, conflicts between transactions, and a server short of resources.
	return !error.code || /^(PGRST[03]|08|40|53|55|57)/.test(error.code);
}
