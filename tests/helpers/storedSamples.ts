/**
 * Loads the frozen data in tests/fixtures/: what released versions really stored, recorded by running their own code
 * (sending messages, group turns, images, a failed and a stopped reply) against scripted providers.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import Dexie from "dexie";

import type { FakeCloudBackend } from "./fakeCloudBackend";

export const INDEXEDDB_SAMPLES = ["v1.1.0", "v1.6.0", "v1.7.3", "v1.8.4", "v1.8.19"] as const;
export const CLOUD_SAMPLES = ["v1.6.0", "v1.7.3", "v1.8.19"] as const;

interface IndexedDbSample {
	schemaVersion: number;
	stores: Record<string, string>;
	tables: Record<string, any[]>;
}

export interface CloudSample {
	password: string;
	userId: string;
	rows: Record<string, any[]>;
	/** Encrypted media by storage path, as base64. */
	blobs: Record<string, string>;
}

const readFixture = (folder: string, name: string): any =>
	JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../fixtures", folder, `${name}.json`), "utf8"));

export function base64Bytes(base64: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** Turns the fixture's JSON stand-ins back into the values IndexedDB held. A FileList comes back as an array. */
function revive(value: any): any {
	if (Array.isArray(value)) return value.map(revive);
	if (typeof value !== "object" || value === null) return value;
	if (value.$undefined) return undefined;
	if (value.$date) return new Date(value.$date);
	if (value.$fileList) return value.$fileList.map(revive);
	if (value.$file) {
		const { base64, name, type, lastModified } = value.$file;
		return new File([base64Bytes(base64)], name, { type, lastModified });
	}
	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, revive(entry)]));
}

export function readIndexedDbSample(version: string): IndexedDbSample {
	const sample = readFixture("indexeddb", version) as IndexedDbSample;
	return { ...sample, tables: revive(sample.tables) };
}

export function readCloudSample(version: string): CloudSample {
	return readFixture("cloud-sync", version);
}

/** Fills the cloud as that version left it: with messages in one row per position, which is `message_format` 2. */
export function installCloudSample(backend: FakeCloudBackend, version: string): CloudSample {
	const sample = readCloudSample(version);
	for (const [table, rows] of Object.entries(sample.rows)) {
		for (const row of rows) {
			backend.rowsOf(table).push(table === "user_synced_chats" ? { ...row, message_format: 2 } : { ...row });
		}
	}
	for (const [path, base64] of Object.entries(sample.blobs)) {
		backend.state.blobs.set(path, new Blob([base64Bytes(base64)]));
	}
	return sample;
}

/** Leaves the browser's database as that version left it, with its schema. */
export async function installIndexedDbSample(version: string): Promise<IndexedDbSample> {
	const sample = readIndexedDbSample(version);
	await Dexie.delete("chatDB");
	const old = new Dexie("chatDB");
	old.version(sample.schemaVersion).stores(sample.stores);
	for (const [table, rows] of Object.entries(sample.tables)) await old.table(table).bulkAdd(rows);
	old.close();
	return sample;
}

/** What a user sees of a message stored in the Gemini-shaped format used up to v1.8.19. */
export async function describeOldMessage(message: any): Promise<MessageFacts> {
	const parts: any[] = message.parts ?? [];
	const files: File[] = parts.flatMap((part) => Array.from(part.attachments ?? []));
	return {
		sender: message.role === "user" ? "user" : (message.personalityid ?? "unknown"),
		text: parts.map((part) => (part.thought ? "" : (part.text ?? ""))).join(""),
		reasoning: message.thinking ?? "",
		reasoningImages: [
			...parts.filter((part) => part.thought && part.inlineData).map((part) => part.inlineData.data),
			...(message.generatedImages ?? []).filter((image: any) => image.thought).map((image: any) => image.base64)
		],
		images: (message.generatedImages ?? [])
			.filter((image: any) => !image.thought)
			.map((image: any) => image.base64),
		files: await Promise.all(files.map(describeFile)),
		signatures: [
			...parts.filter((part) => part.text && !part.thought).map((part) => part.thoughtSignature),
			...(message.generatedImages ?? [])
				.filter((image: any) => !image.thought)
				.map((image: any) => image.thoughtSignature)
		].filter(Boolean),
		grounding: message.groundingContent ?? "",
		hidden: !!message.hidden,
		interrupted: !!message.interrupted,
		round: message.roundIndex ?? null,
		model: message.originModel ?? null,
		requestSlugs: message.debugInfo?.requestSlugs ?? []
	};
}

export interface MessageFacts {
	sender: string;
	text: string;
	reasoning: string;
	reasoningImages: string[];
	images: string[];
	files: Array<{ name: string; type: string; lastModified: number; base64: string }>;
	signatures: string[];
	grounding: string;
	hidden: boolean;
	interrupted: boolean;
	round: number | null;
	model: string | null;
	requestSlugs: string[];
}

export async function describeFile(file: File): Promise<MessageFacts["files"][number]> {
	const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");
	return { name: file.name, type: file.type, lastModified: file.lastModified, base64 };
}
