import type { DbChat } from "../types/Chat";
import type { LibraryStorage } from "../types/LibraryStorage";
import type { DbPersonality } from "../types/Personality";
import type {
	ParsedTakeout,
	TakeoutCategory,
	TakeoutConflictResolution,
	TakeoutDestination,
	ImportPayload,
	TakeoutDocument,
	TakeoutSource
} from "../types/Takeout";
import { createTakeoutDocument, parseImportText, planTakeoutImport } from "../utils/takeout";
import * as cloudAccount from "./CloudAccount.service";
import { deviceStorage } from "./DeviceStorage.service";
import { reloadLibrary } from "./LibraryReload.service";
import { getStorage } from "./Storage.service";
import * as supabaseService from "./Supabase.service";

export interface TakeoutProgress {
	phase: "reading" | "media" | "packaging" | "validating" | "importing" | "done";
	completed: number;
	total: number;
	message: string;
}

export interface TakeoutDestinationOption {
	available: boolean;
	ready?: boolean;
	reason?: string;
}

export interface TakeoutImportDestinations {
	local: TakeoutDestinationOption;
	cloud: TakeoutDestinationOption;
}

export interface BuildTakeoutExportResult {
	source: TakeoutSource;
	document: TakeoutDocument;
	filename: string;
}

export interface TakeoutImportInspection {
	destination: TakeoutDestination;
	kind: ParsedTakeout["kind"];
	categories: TakeoutCategory[];
	payload: ImportPayload;
	existingChats: DbChat[];
	existingPersonas: DbPersonality[];
	existingSettings: Record<string, string>;
	conflicts: {
		chats: number;
		personas: number;
		roleplay: number;
	};
	warnings: string[];
}

export interface TakeoutImportResult {
	destination: TakeoutDestination;
	categories: TakeoutCategory[];
	imported: {
		chats: number;
		messages: number;
		personas: number;
		attachments: number;
		generatedImages: number;
		settings: number;
	};
	skipped: {
		chats: number;
		personas: number;
		roleplay: number;
	};
	failed: {
		chats: number;
		personas: number;
		settings: number;
	};
	partial: boolean;
	errors: string[];
	warnings: string[];
}

function countImportedChatContent(chats: DbChat[]): {
	messages: number;
	attachments: number;
	generatedImages: number;
} {
	let messages = 0;
	let attachments = 0;
	let generatedImages = 0;
	for (const chat of chats) {
		messages += chat.content.length;
		for (const part of chat.content.flatMap((message) => message.content)) {
			if (part.type === "image") generatedImages++;
			if (part.type === "file") attachments++;
		}
	}
	return { messages, attachments, generatedImages };
}

interface CommitTakeoutImportOptions {
	createId?: () => string;
	onProgress?: (progress: TakeoutProgress) => void;
}

function report(onProgress: ((progress: TakeoutProgress) => void) | undefined, progress: TakeoutProgress): void {
	onProgress?.(progress);
}

export async function buildTakeoutExport(
	categories: readonly TakeoutCategory[],
	onProgress?: (progress: TakeoutProgress) => void,
	signal?: AbortSignal,
	sourceOverride?: TakeoutSource
): Promise<BuildTakeoutExportResult> {
	signal?.throwIfAborted();
	if (categories.length === 0) throw new Error("Select at least one category to export.");

	// The move to another domain takes what this browser has, wherever the account's library is.
	const storage = sourceOverride === "local" ? deviceStorage : getStorage();
	const source = storage.kind;
	storage.assertReadyForExport();

	report(onProgress, { phase: "reading", completed: 0, total: 1, message: `Reading ${source} data…` });

	const chats: DbChat[] = [];
	if (categories.includes("chats")) {
		const listed = await storage.listChats();
		const includeMedia = categories.includes("media");
		for (const [index, chat] of listed.entries()) {
			signal?.throwIfAborted();
			report(onProgress, {
				phase: includeMedia ? "media" : "reading",
				completed: index,
				total: listed.length,
				message: `Reading chat ${index + 1} of ${listed.length}…`
			});
			const content = await storage
				.loadCompleteMessages(chat.id, { media: includeMedia, signal })
				.catch((error) => {
					signal?.throwIfAborted();
					const name = chat.title || chat.id;
					throw new Error(`Failed to read complete message history for “${name}”.`, { cause: error });
				});
			signal?.throwIfAborted();
			chats.push({ ...chat, content });
		}
	}
	const personas = categories.includes("personas") ? await storage.listPersonas() : [];
	const settings = await storage.readSettings();

	report(onProgress, { phase: "packaging", completed: 0, total: 1, message: "Building takeout file…" });
	signal?.throwIfAborted();
	const document = await createTakeoutDocument({ source, categories, chats, personas, settings });
	signal?.throwIfAborted();
	report(onProgress, { phase: "done", completed: 1, total: 1, message: "Takeout is ready." });

	const date = document.exportedAt.slice(0, 10);
	return { source, document, filename: `zozo-chat-takeout-${date}.json` };
}

export async function getTakeoutImportDestinations(): Promise<TakeoutImportDestinations> {
	const user = await supabaseService.getCurrentUser();
	// Migration defers the unlock prompt, so its preference cache may not be populated yet.
	if (user) {
		await cloudAccount.fetchCloudPreferences({ throwOnError: true });
	}
	const isOn = cloudAccount.isCloudStorageOn();
	const subscription = user ? await supabaseService.getUserSubscription() : null;
	const tier = supabaseService.getSubscriptionTier(subscription);
	const cloudEligible = !!user && (tier === "pro" || tier === "pro_plus" || tier === "max");

	return {
		local: isOn
			? {
					available: false,
					reason: "Your library is in Cloud Storage. Move it back to this device to import only here."
				}
			: { available: true },
		cloud: cloudEligible
			? { available: true, ready: cloudAccount.isCloudStorageOpen() }
			: {
					available: false,
					reason: user ? "Cloud Storage requires an eligible plan." : "Sign in to use Cloud Storage."
				}
	};
}

function readFileText(file: File): Promise<string> {
	if (typeof file.text === "function") return file.text();
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${file.name}.`));
		reader.onload = () => resolve(String(reader.result ?? ""));
		reader.readAsText(file);
	});
}

async function parseImportFiles(files: readonly File[]): Promise<ParsedTakeout> {
	if (files.length === 0) throw new Error("Choose at least one takeout, chat, or persona file.");
	const parsed = [];
	for (const file of files) parsed.push(await parseImportText(await readFileText(file), file.name));
	if (parsed.some((entry) => entry.kind === "unified")) {
		if (parsed.length !== 1) {
			throw new Error("Import one unified takeout at a time. Multiple selection is supported for legacy files.");
		}
		return parsed[0];
	}

	const categories = new Set<TakeoutCategory>();
	const payload: ImportPayload = {};
	for (const entry of parsed) {
		entry.categories.forEach((category) => categories.add(category));
		if (entry.payload.chats) payload.chats = [...(payload.chats || []), ...entry.payload.chats];
		if (entry.payload.personas) payload.personas = [...(payload.personas || []), ...entry.payload.personas];
	}
	return { kind: "legacy", categories: [...categories], payload };
}

async function readChatsForImport(storage: LibraryStorage, importedIds: ReadonlySet<string | undefined>) {
	const chats: DbChat[] = [];
	for (const chat of await storage.listChats()) {
		// Details are enough to keep IDs unique. Only a conflict compares content, and reading the rest could
		// download the user's whole media library and fail the import on any unrelated chat's problem.
		if (!importedIds.has(chat.id)) {
			chats.push(chat);
			continue;
		}
		const content = await storage.loadCompleteMessages(chat.id, { media: true }).catch((error) => {
			throw new Error(`Failed to inspect chat “${chat.title || chat.id}”.`, { cause: error });
		});
		chats.push({ ...chat, content });
	}
	return chats;
}

/** A destination is only offered while the library is there, so it is where the library is once this returns. */
async function getImportStorage(destination: TakeoutDestination): Promise<LibraryStorage> {
	const destinations = await getTakeoutImportDestinations();
	const option = destinations[destination];
	if (!option.available) throw new Error(option.reason ?? `${destination} import is unavailable.`);
	if (destination === "cloud" && !option.ready) {
		throw new Error("Set up or unlock Cloud Storage before importing to it.");
	}
	return getStorage();
}

export async function inspectTakeoutImport(
	files: readonly File[],
	destination: TakeoutDestination,
	onProgress?: (progress: TakeoutProgress) => void
): Promise<TakeoutImportInspection> {
	const storage = await getImportStorage(destination);
	report(onProgress, { phase: "validating", completed: 0, total: files.length, message: "Validating import…" });
	const parsed = await parseImportFiles(files);
	const existingChats = await readChatsForImport(storage, new Set(parsed.payload.chats?.map((chat) => chat.id)));
	const existingPersonas = await storage.listPersonas();
	const existingSettings = await storage.readSettings();
	const previewPlan = planTakeoutImport({
		payload: parsed.payload,
		existingChats,
		existingPersonas,
		existingSettings,
		resolution: "overwrite"
	});
	report(onProgress, {
		phase: "validating",
		completed: files.length,
		total: files.length,
		message: "Import is ready."
	});

	return {
		destination,
		kind: parsed.kind,
		categories: parsed.categories,
		payload: parsed.payload,
		existingChats,
		existingPersonas,
		existingSettings,
		conflicts: previewPlan.conflicts,
		warnings: previewPlan.warnings
	};
}

export async function commitTakeoutImport(
	inspection: TakeoutImportInspection,
	resolution: TakeoutConflictResolution,
	options: CommitTakeoutImportOptions = {}
): Promise<TakeoutImportResult> {
	const storage = await getImportStorage(inspection.destination);
	const plan = planTakeoutImport({
		payload: inspection.payload,
		existingChats: inspection.existingChats,
		existingPersonas: inspection.existingPersonas,
		existingSettings: inspection.existingSettings,
		resolution,
		createId: options.createId
	});

	const outcome = await storage.importLibrary(plan, (completed, total, message) =>
		report(options.onProgress, { phase: "importing", completed, total, message })
	);
	await reloadLibrary();

	const settingsCount = Object.keys(plan.settings).length;
	const failed = {
		chats: plan.chats.length - outcome.chats.length,
		personas: plan.personas.length - outcome.personas.length,
		settings: outcome.savedSettings ? 0 : settingsCount
	};
	report(options.onProgress, { phase: "done", completed: 1, total: 1, message: "Import complete." });
	return {
		destination: inspection.destination,
		categories: inspection.categories,
		imported: {
			chats: outcome.chats.length,
			personas: outcome.personas.length,
			settings: settingsCount - failed.settings,
			...countImportedChatContent(outcome.chats)
		},
		skipped: plan.skipped,
		failed,
		partial: failed.chats + failed.personas + failed.settings > 0,
		errors: outcome.errors,
		warnings: plan.warnings
	};
}

export function downloadTakeout(takeout: TakeoutDocument, filename: string): void {
	const blob = new Blob([JSON.stringify(takeout, null, 2)], { type: "application/json" });
	const url = URL.createObjectURL(blob);
	const anchor = documentElement("a");
	anchor.href = url;
	anchor.download = filename;
	anchor.style.display = "none";
	document.body.append(anchor);
	try {
		anchor.click();
	} finally {
		anchor.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 0);
	}
}

function documentElement<K extends keyof HTMLElementTagNameMap>(tagName: K): HTMLElementTagNameMap[K] {
	return document.createElement(tagName);
}
