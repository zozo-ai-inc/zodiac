/**
 * Personas in Cloud Storage: one encrypted row each. Every read has the changes on top that wait to be uploaded, see
 * PendingSaves.service.ts.
 */

import type { EncryptedRow, PendingPersonaSave } from "../types/PendingSave";
import type { DbPersonality } from "../types/Personality";
import { runExclusively } from "../utils/exclusive";
import {
	canUpload,
	isCloudQuotaExceededError,
	notifyChangeKept,
	notifyChangeRefused,
	notifyIfCloudQuotaExceeded
} from "./CloudAccount.service";
import * as crypto from "./Crypto.service";
import * as pendingSaves from "./PendingSaves.service";
import { getCurrentUser, supabase } from "./Supabase.service";

const PERSONAS_LOCK = "zodiac-synced-personas";
/** Client-side page size for reading personas from Supabase. Independent of
 *  the server-side PostgREST max-rows setting (typically 1000 on hosted
 *  Supabase). Cursor-based paging handles lower server caps safely. */
const READ_PAGE_SIZE = 500;
const CACHE_TTL_MS = 5000;

interface PersonaRow extends EncryptedRow {
	id: string;
	deleted: boolean;
}

/** Every persona row, deleted ones included. Throws when they cannot all be read. */
async function fetchPersonaRows(userId: string): Promise<PersonaRow[]> {
	const rows: PersonaRow[] = [];
	while (true) {
		let query = supabase
			.from("user_synced_personas")
			.select("id, encrypted_data, iv, deleted")
			.eq("user_id", userId)
			.order("id", { ascending: true })
			.limit(READ_PAGE_SIZE);
		if (rows.length > 0) query = query.gt("id", rows[rows.length - 1].id);
		const { data, error } = await query;
		if (error) throw new Error(`Failed to read your cloud personas: ${error.message}`);
		if (data.length === 0) return rows;
		rows.push(...data);
	}
}

const decryptPersona = async (key: CryptoKey, row: EncryptedRow): Promise<DbPersonality> =>
	JSON.parse(await crypto.decrypt(key, crypto.fromHex(row.encrypted_data), crypto.fromHex(row.iv)));

/**
 * Reads all personas, with changes on top that wait to be uploaded unless the cloud has a newer version. `failed` counts
 * the ones that could not be decrypted, and `deletedIds` are the ones that are gone.
 */
export async function readAllPersonas(): Promise<{
	personas: DbPersonality[];
	deletedIds: string[];
	failed: number;
}> {
	const { userId, key } = await getAccess();
	const rows = await fetchPersonaRows(userId);
	const personas = new Map<string, DbPersonality>();
	let failed = 0;
	for (const row of rows.filter((candidate) => !candidate.deleted)) {
		try {
			personas.set(row.id, await decryptPersona(key, row));
		} catch (error) {
			console.error(`Failed to decrypt persona ${row.id}`, error);
			failed++;
		}
	}
	for (const pending of await pendingSaves.list("persona")) {
		const current = personas.get(pending.entityId);
		if (!current && !pending.isNew) continue;
		const changed = await decryptPersona(key, pending);
		if (!current || !isNewer(current, changed)) personas.set(pending.entityId, changed);
	}
	const deletedIds = rows.filter((row) => row.deleted && !personas.has(row.id)).map((row) => row.id);
	return { personas: [...personas.values()], deletedIds, failed };
}

export const isNewer = (a: DbPersonality, b: DbPersonality) =>
	(Number(a.lastModified) || 0) > (Number(b.lastModified) || 0);

async function getAccess(): Promise<{ userId: string; key: CryptoKey }> {
	const user = canUpload() ? await getCurrentUser() : null;
	const key = crypto.getCachedKey();
	if (!user || !key) throw new Error("Cloud Storage is locked. Unlock it and try again.");
	return { userId: user.id, key };
}

/** The personas as last read or saved. Every message and card asks for them, and reading them is a download. */
let cache: { personas: DbPersonality[]; readAt: number } | null = null;
let reading: Promise<DbPersonality[]> | null = null;

export function clearCache(): void {
	cache = null;
	reading = null;
}

function updateCache(change: (personas: DbPersonality[]) => DbPersonality[]): void {
	if (cache) cache = { ...cache, personas: change(cache.personas) };
	// A read that started before this change does not have it.
	reading = null;
}

/** All personas, at most a few seconds old. Throws when they cannot be read, which is different from having none. */
export async function listPersonas(): Promise<DbPersonality[]> {
	if (cache && Date.now() - cache.readAt < CACHE_TTL_MS) return cache.personas;
	if (reading) return await reading;

	const run = readAllPersonas()
		.then(({ personas }) => {
			if (reading === run) cache = { personas, readAt: Date.now() };
			return personas;
		})
		.finally(() => {
			if (reading === run) reading = null;
		});
	reading = run;
	return await run;
}

/** One persona, from the last successful read when the cloud cannot be reached. */
export async function getPersona(id: string): Promise<DbPersonality | undefined> {
	const personas = await listPersonas().catch((error) => {
		if (!cache) throw error;
		console.warn("Using personas as they were last read", error);
		return cache.personas;
	});
	return personas.find((persona) => persona.id === id);
}

// ── Writing ────────────────────────────────────────────────────────────────

/**
 * Uploads a persona, replacing the one with its id. With `keepIfFailed`, one that cannot be delivered is kept to be
 * retried and counts as saved; `isNew` says that it does not exist in the cloud yet.
 */
export async function savePersona(
	persona: DbPersonality,
	options: { keepIfFailed?: boolean; isNew?: boolean } = {}
): Promise<void> {
	const { userId, key } = await getAccess();
	const { ciphertext, iv } = await crypto.encrypt(key, JSON.stringify(persona));
	const row: EncryptedRow = { encrypted_data: crypto.toHex(ciphertext), iv: crypto.toHex(iv) };

	await runExclusively(PERSONAS_LOCK, async () => {
		const { error } = await supabase
			.from("user_synced_personas")
			.upsert({ user_id: userId, id: persona.id, ...row, deleted: false });
		const [earlier] = (await pendingSaves.list("persona")).filter((save) => save.entityId === persona.id);
		if (!error) {
			if (earlier) await pendingSaves.removeAllOf(persona.id);
			return;
		}

		const isKept =
			!!options.keepIfFailed && (isCloudQuotaExceededError(error) || pendingSaves.isWorthRetrying(error));
		if (!isKept) {
			await notifyIfCloudQuotaExceeded(error);
			throw new Error(`Couldn't save this persona to Cloud Storage: ${error.message}`, { cause: error });
		}
		// Only the latest version is worth uploading.
		if (earlier) await pendingSaves.update({ ...earlier, ...row });
		else await pendingSaves.add("persona", { entityId: persona.id, isNew: !!options.isNew, ...row });
		void notifyChangeKept(error);
	});
	updateCache((personas) => [...personas.filter(({ id }) => id !== persona.id), persona]);
}

/** Uploads a persona that had to wait. Whatever another device changed later is newer and stays. */
async function retryPersona(userId: string, key: CryptoKey, pending: PendingPersonaSave): Promise<void> {
	const id = pending.entityId;
	const row = { encrypted_data: pending.encrypted_data, iv: pending.iv, deleted: false };
	const { data: current, error: readError } = await supabase
		.from("user_synced_personas")
		.select("encrypted_data, iv, deleted")
		.eq("user_id", userId)
		.eq("id", id)
		.maybeSingle();
	if (readError) return;

	const isSaved = current?.iv === pending.iv;
	const isOutdated = current
		? current.deleted || isNewer(await decryptPersona(key, current), await decryptPersona(key, pending))
		: !pending.isNew;
	if (!isSaved && !isOutdated) {
		const table = supabase.from("user_synced_personas");
		// Naming the version that was just read keeps a change made in between.
		const { data, error } = current
			? await table.update(row).eq("user_id", userId).eq("id", id).eq("iv", current.iv).select("id")
			: await table.insert({ user_id: userId, id, ...row }).select("id");
		if (error || data.length === 0) return;
	}
	await pendingSaves.remove(pending);
	if (!isSaved && isOutdated) notifyChangeRefused("persona-changed");
}

/**
 * Marks a persona as deleted. A failure is not retried: the user is told, and a delete that runs much later could remove
 * something they went on using.
 */
export async function deletePersona(personaId: string): Promise<void> {
	const { userId } = await getAccess();
	const { error } = await supabase
		.from("user_synced_personas")
		.update({ deleted: true })
		.eq("user_id", userId)
		.eq("id", personaId);
	if (error) {
		throw new Error("Couldn't delete the persona from the cloud. Try again when you're online.", { cause: error });
	}
	await pendingSaves.removeAllOf(personaId);
	updateCache((personas) => personas.filter(({ id }) => id !== personaId));
}

/** Uploads the personas that wait. Returns how many there were. */
export async function retryPersonas(): Promise<number> {
	const { userId, key } = await getAccess();
	return await runExclusively(PERSONAS_LOCK, async () => {
		const pending = await pendingSaves.list("persona");
		for (const save of pending) await retryPersona(userId, key, save);
		if (pending.length > 0) clearCache();
		return pending.length;
	});
}
