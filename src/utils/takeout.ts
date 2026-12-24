/**
 * Takeout files are user backups and must keep restoring after the app changes.
 *
 * A file exported by any released version has to import on every later version:
 * - Removing or renaming a setting, field or category must not reject older files. Unknown
 *   settings are dropped on import, and renamed ones need an explicit migration here.
 * - Validation rejects tampered or inconsistent files, not data the current version lacks.
 * - Breaking the document shape means a new TAKEOUT_SCHEMA_VERSION plus an upgrade path for
 *   older versions, never a stricter check on the existing one.
 *
 * Frozen exports from older versions live in tests/fixtures/takeout/ and must keep importing.
 * Add one there whenever the format or its settings change.
 */
import { v4 as uuidv4, validate as isUuid } from "uuid";
import { APP_VERSION } from "../constants/App";
import {
	DEFAULT_TAKEOUT_CATEGORIES,
	TAKEOUT_CATEGORIES,
	TAKEOUT_FORMAT,
	TAKEOUT_SCHEMA_VERSION,
	TAKEOUT_SETTING_KEYS
} from "../constants/Takeout";
import { SETTINGS_STORAGE_KEYS } from "../constants/SettingsStorageKeys";
import { isBlobReference } from "../types/BlobReference";
import type { Chat, DbChat } from "../types/Chat";
import type { ChatMessage } from "../types/ChatMessage";
import type { DbPersonality, Personality } from "../types/Personality";
import type {
	ImportedChat,
	ImportPayload,
	ParsedTakeout,
	TakeoutCategory,
	TakeoutChat,
	TakeoutConflictResolution,
	TakeoutDocument,
	TakeoutImportPlan,
	TakeoutMissingMedia,
	TakeoutPayload,
	TakeoutSource
} from "../types/Takeout";
import { base64Size } from "./messageContent";
import { createMessageId, legacyMessageId } from "./messageIds";
import { messageFromJson, messageToJson } from "./messageJson";

export { DEFAULT_TAKEOUT_CATEGORIES, TAKEOUT_CATEGORIES, TAKEOUT_FORMAT, TAKEOUT_SCHEMA_VERSION };

interface CreateTakeoutDocumentArgs {
	source: TakeoutSource;
	categories: readonly TakeoutCategory[];
	chats: Array<Chat & { id?: string }>;
	personas: DbPersonality[];
	settings: Record<string, string>;
	exportedAt?: string;
	appVersion?: string;
}

interface PlanTakeoutImportArgs {
	payload: {
		chats?: Array<Omit<ImportedChat, "lostMedia"> & { lostMedia?: number }>;
		personas?: Array<DbPersonality | (Personality & { id?: string })>;
		settings?: Record<string, string>;
	};
	existingChats: DbChat[];
	existingPersonas: DbPersonality[];
	existingSettings?: Record<string, string>;
	resolution: TakeoutConflictResolution;
	createId?: () => string;
}

const RESERVED_PERSONA_REFERENCES = new Set(["-1", "user", "__narrator__"]);

export function describeMediaCount(count: number): string {
	return count === 1 ? "1 attachment or image" : `${count} attachments or images`;
}

async function serializeChat(
	{ content, lastModified, ...details }: Chat & { id?: string },
	includeMedia: boolean,
	missingMedia: TakeoutMissingMedia[]
): Promise<TakeoutChat> {
	let missing = 0;
	const messages = content.map(
		(message): ChatMessage => ({
			...message,
			content: message.content.flatMap((part) => {
				if (part.type === "file" || part.type === "image") {
					if (!includeMedia) return [];
					// Media still referenced here no longer exists in the cloud, so leaving it out loses nothing.
					if (isBlobReference(part.data)) {
						missing++;
						return [];
					}
				}
				if ("signature" in part && isBlobReference(part.signature)) return { ...part, signature: undefined };
				return part;
			})
		})
	);
	if (missing > 0) missingMedia.push({ chat: details.title || details.id || "", count: missing });
	return {
		...details,
		content: await Promise.all(
			messages.map(async (message) => ({
				id: message.id,
				position: message.position,
				...(await messageToJson(message))
			}))
		),
		lastModified: lastModified ? new Date(lastModified).toISOString() : undefined
	};
}

function collectSettings(
	storedSettings: Record<string, string>,
	categories: ReadonlySet<TakeoutCategory>
): Record<string, string> {
	const selectedKeys = new Set<string>();
	for (const [category, keys] of Object.entries(TAKEOUT_SETTING_KEYS) as Array<
		[Exclude<TakeoutCategory, "chats" | "media" | "personas">, readonly string[]]
	>) {
		if (!categories.has(category)) continue;
		for (const key of keys) selectedKeys.add(key);
	}

	const settings: Record<string, string> = {};
	for (const key of selectedKeys) {
		if (Object.hasOwn(storedSettings, key)) settings[key] = storedSettings[key];
	}
	return settings;
}

function countSettingsByCategory(settings: Record<string, string>, category: TakeoutCategory): number {
	if (!(category in TAKEOUT_SETTING_KEYS)) return 0;
	const values = TAKEOUT_SETTING_KEYS[category as keyof typeof TAKEOUT_SETTING_KEYS]
		.filter((key) => Object.hasOwn(settings, key))
		.map((key) => settings[key]);
	if (category === "loras" || category === "pins") {
		return values.reduce((total, value) => total + parseStoredStrings(value).length, 0);
	}
	if (category === "roleplay") {
		return values.reduce((total, value) => {
			try {
				const parsed = JSON.parse(value);
				return total + (Array.isArray(parsed) ? parsed.length : 1);
			} catch {
				return total + 1;
			}
		}, 0);
	}
	return values.length;
}

function countPortableMedia(chats: TakeoutChat[]): {
	attachments: number;
	generatedImages: number;
	mediaBytes: number;
} {
	const parts = chats.flatMap((chat) => chat.content.flatMap((message) => message.content));
	const files = parts.filter((part) => part.type === "file");
	const images = parts.filter((part) => part.type === "image");
	return {
		attachments: files.length,
		generatedImages: images.length,
		mediaBytes: [...files, ...images].reduce(
			(total, part) => total + (typeof part.data === "string" ? base64Size(part.data) : 0),
			0
		)
	};
}

/** The same counts for a schema 1 document, whose messages have Gemini's shape. */
function countOldMedia(chats: any[]): { attachments: number; generatedImages: number } {
	const messages = chats.flatMap((chat) => chat.content);
	return {
		attachments: messages
			.flatMap((message) => message.parts ?? [])
			.reduce((total, part) => total + (part.attachments?.length ?? 0), 0),
		generatedImages: messages.reduce((total, message) => total + (message.generatedImages?.length ?? 0), 0)
	};
}

function integrityInput(document: Omit<TakeoutDocument, "integrity">): string {
	return JSON.stringify(document);
}

async function sha256(value: string): Promise<string> {
	const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createTakeoutDocument(args: CreateTakeoutDocumentArgs): Promise<TakeoutDocument> {
	const invalidCategory = args.categories.find((category) => !TAKEOUT_CATEGORIES.includes(category));
	if (invalidCategory) throw new Error(`Unsupported takeout category: ${invalidCategory}`);

	const categorySet = new Set(args.categories);
	const categories = TAKEOUT_CATEGORIES.filter((category) => categorySet.has(category));
	const includeChats = categorySet.has("chats");
	const includeMedia = includeChats && categorySet.has("media");
	const missingMedia: TakeoutMissingMedia[] = [];
	const chats = includeChats
		? await Promise.all(args.chats.map((chat) => serializeChat(chat, includeMedia, missingMedia)))
		: [];
	const personas = categorySet.has("personas") ? structuredClone(args.personas) : [];
	const settings = collectSettings(args.settings, categorySet);
	const media = countPortableMedia(chats);

	const payload: TakeoutPayload = {};
	if (includeChats) payload.chats = chats;
	if (categorySet.has("personas")) payload.personas = personas;
	if (Object.keys(settings).length > 0) payload.settings = settings;

	const withoutIntegrity: Omit<TakeoutDocument, "integrity"> = {
		format: TAKEOUT_FORMAT,
		schemaVersion: TAKEOUT_SCHEMA_VERSION,
		appVersion: args.appVersion ?? APP_VERSION,
		exportedAt: args.exportedAt ?? new Date().toISOString(),
		source: args.source,
		manifest: {
			categories,
			omittedCategories: TAKEOUT_CATEGORIES.filter((category) => !categorySet.has(category)),
			counts: {
				chats: chats.length,
				messages: chats.reduce((total, chat) => total + chat.content.length, 0),
				personas: personas.length,
				attachments: media.attachments,
				generatedImages: media.generatedImages,
				settings: countSettingsByCategory(settings, "settings"),
				themes: countSettingsByCategory(settings, "themes"),
				loras: countSettingsByCategory(settings, "loras"),
				pins: countSettingsByCategory(settings, "pins"),
				roleplay: countSettingsByCategory(settings, "roleplay"),
				apiKeys: countSettingsByCategory(settings, "apiKeys")
			},
			mediaBytes: media.mediaBytes,
			apiKeysIncluded: categorySet.has("apiKeys"),
			...(missingMedia.length > 0 ? { missingMedia } : {})
		},
		payload
	};

	return {
		...withoutIntegrity,
		integrity: {
			algorithm: "SHA-256",
			digest: await sha256(integrityInput(withoutIntegrity))
		}
	};
}

function isObject(value: unknown): value is Record<string, any> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChatLike(value: unknown): value is TakeoutChat {
	return isObject(value) && typeof value.title === "string" && Array.isArray(value.content);
}

function isLegacyPersona(value: unknown): value is DbPersonality {
	return isObject(value) && typeof value.name === "string" && typeof value.prompt === "string";
}

function takeoutCategoryForSetting(key: string): TakeoutCategory | undefined {
	for (const [category, keys] of Object.entries(TAKEOUT_SETTING_KEYS) as Array<
		[TakeoutCategory, readonly string[]]
	>) {
		if (keys.includes(key)) return category;
	}
	return undefined;
}

function validateTakeoutPayload(
	payload: unknown,
	categories: readonly TakeoutCategory[]
): asserts payload is TakeoutPayload {
	if (!isObject(payload)) throw new Error("Takeout payload is missing or invalid.");
	if (payload.chats !== undefined && !categories.includes("chats")) {
		throw new Error("Takeout payload contains chats without declaring the chats category.");
	}
	if (payload.personas !== undefined && !categories.includes("personas")) {
		throw new Error("Takeout payload contains personas without declaring the personas category.");
	}
	if (payload.chats !== undefined && (!Array.isArray(payload.chats) || !payload.chats.every(isChatLike))) {
		throw new Error("Takeout chats are invalid.");
	}
	if (
		payload.personas !== undefined &&
		(!Array.isArray(payload.personas) || !payload.personas.every(isLegacyPersona))
	) {
		throw new Error("Takeout personas are invalid.");
	}
	if (payload.settings !== undefined && !isObject(payload.settings)) {
		throw new Error("Takeout settings are invalid.");
	}
	for (const [key, value] of Object.entries(payload.settings || {})) {
		if (typeof value !== "string") throw new Error(`Takeout setting “${key}” must be a string.`);
		const category = takeoutCategoryForSetting(key);
		// Unknown keys are settings this version no longer has; withoutUnknownSettings drops them.
		if (category && !categories.includes(category)) {
			throw new Error(`Takeout setting “${key}” is not allowed by its manifest categories.`);
		}
	}
}

function withoutUnknownSettings<T extends { settings?: Record<string, string> }>(payload: T): T {
	if (!payload.settings) return payload;
	const settings = Object.fromEntries(
		Object.entries(payload.settings).filter(([key]) => takeoutCategoryForSetting(key) !== undefined)
	);
	const { settings: _settings, ...rest } = payload;
	return (Object.keys(settings).length > 0 ? { ...rest, settings } : rest) as T;
}

// Settings counts are not compared: older exports count settings this version no longer has,
// and nothing on import reads them. The integrity digest already covers corruption.
function validateManifestCounts(document: TakeoutDocument): void {
	const chats = document.payload.chats || [];
	const personas = document.payload.personas || [];
	const media = document.schemaVersion === 1 ? countOldMedia(chats) : countPortableMedia(chats);
	const actual = {
		chats: chats.length,
		messages: chats.reduce((total, chat) => total + chat.content.length, 0),
		personas: personas.length,
		attachments: media.attachments,
		generatedImages: media.generatedImages
	};
	for (const [key, count] of Object.entries(actual)) {
		if (document.manifest.counts[key as keyof typeof actual] !== count) {
			throw new Error(`Takeout manifest count mismatch for ${key}.`);
		}
	}
}

/**
 * Reads a chat from a file of any version. References to cloud storage are dropped even when the bytes are there too:
 * an imported copy would share them with its original, and deleting either chat would destroy them for both.
 */
function readImportedChat(raw: any): ImportedChat {
	let lostMedia = 0;
	const id = typeof raw.id === "string" && raw.id ? raw.id : undefined;
	const usedIds = new Set<string>();
	const content = (raw.content as unknown[]).map((json, index): ChatMessage => {
		const { id: messageId, position, ...rest } = (isObject(json) ? json : {}) as Record<string, any>;
		// A file edited by hand can repeat an id, and two messages with the same one would overwrite each other.
		const isUsable = typeof messageId === "string" && isUuid(messageId) && !usedIds.has(messageId);
		if (isUsable) usedIds.add(messageId);
		const message = messageFromJson(
			isObject(json) ? rest : json,
			isUsable ? messageId : legacyMessageId(id ?? "", index),
			typeof position === "number" ? position : index,
			{ onLostMedia: () => lostMedia++ }
		);
		return {
			...message,
			content: message.content.flatMap((part) => {
				if ((part.type === "file" || part.type === "image") && isBlobReference(part.data)) {
					lostMedia++;
					return [];
				}
				if (!("signature" in part) || !isBlobReference(part.signature)) return part;
				const { signature: _signature, ...unsigned } = part;
				return unsigned;
			})
		};
	});

	const timestamp = typeof raw.timestamp === "number" ? raw.timestamp : new Date(raw.timestamp ?? NaN).getTime();
	const lastModified = new Date(raw.lastModified ?? NaN);
	return {
		title: raw.title,
		...(id ? { id } : {}),
		timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
		...(Number.isNaN(lastModified.getTime()) ? {} : { lastModified }),
		...(raw.groupChat ? { groupChat: raw.groupChat } : {}),
		content,
		lostMedia
	};
}

/** An attachment's size is written next to its bytes, so a file someone edited by hand is caught before importing. */
function validateAttachmentSizes(chats: any[]): void {
	for (const message of chats.flatMap((chat) => chat.content)) {
		const attachments = [
			...(message?.parts ?? []).flatMap((part: any) => part?.attachments ?? []),
			...(message?.content ?? []).filter((part: any) => part?.type === "file")
		];
		for (const { name, size, base64, data } of attachments) {
			const bytes = base64 ?? data;
			if (base64Size(typeof bytes === "string" ? bytes : "") !== size) {
				throw new Error(`Takeout attachment size mismatch for “${name}”.`);
			}
		}
	}
}

const readImportedPayload = ({ chats, ...payload }: TakeoutPayload): ImportPayload => ({
	...payload,
	...(chats ? { chats: chats.map(readImportedChat) } : {})
});

export async function parseImportText(text: string, _fileName = "takeout.json"): Promise<ParsedTakeout> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error("Import file is not valid JSON.");
	}

	if (isObject(parsed) && parsed.format === TAKEOUT_FORMAT) {
		if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== TAKEOUT_SCHEMA_VERSION) {
			throw new Error(`Unsupported takeout schema version: ${String(parsed.schemaVersion)}.`);
		}
		if (!isObject(parsed.manifest) || !isObject(parsed.integrity)) {
			throw new Error("Takeout manifest or integrity data is missing.");
		}
		if (
			!Array.isArray(parsed.manifest.categories) ||
			parsed.manifest.categories.some(
				(category: unknown) =>
					typeof category !== "string" || !TAKEOUT_CATEGORIES.includes(category as TakeoutCategory)
			) ||
			new Set(parsed.manifest.categories).size !== parsed.manifest.categories.length
		) {
			throw new Error("Takeout manifest categories are invalid.");
		}
		if (typeof parsed.appVersion !== "string" || !parsed.appVersion) {
			throw new Error("Takeout app version is missing.");
		}
		if (parsed.source !== "local" && parsed.source !== "cloud") {
			throw new Error("Takeout source is invalid.");
		}
		validateTakeoutPayload(parsed.payload, parsed.manifest.categories as TakeoutCategory[]);
		const document = parsed as TakeoutDocument;
		if (document.integrity.algorithm !== "SHA-256" || typeof document.integrity.digest !== "string") {
			throw new Error("Takeout integrity metadata is invalid.");
		}
		const { integrity: _integrity, ...withoutIntegrity } = document;
		const actualDigest = await sha256(integrityInput(withoutIntegrity));
		if (actualDigest !== document.integrity.digest) {
			throw new Error("Takeout integrity check failed. The file may be incomplete or corrupted.");
		}
		validateManifestCounts(document);
		validateAttachmentSizes(document.payload.chats ?? []);
		return {
			kind: "unified",
			categories: [...document.manifest.categories],
			payload: readImportedPayload(withoutUnknownSettings(document.payload)),
			manifest: document.manifest
		};
	}

	const entries = Array.isArray(parsed) ? parsed : [parsed];
	if (entries.length === 0) throw new Error("Import file contains no records.");
	if (entries.every(isChatLike)) {
		return { kind: "legacy", categories: ["chats"], payload: readImportedPayload({ chats: entries }) };
	}
	if (entries.every(isLegacyPersona)) {
		return { kind: "legacy", categories: ["personas"], payload: { personas: entries as DbPersonality[] } };
	}
	throw new Error("Import file is not a supported Zozo Chat, chat, or persona format.");
}

function comparable(value: unknown): string {
	function normalize(input: unknown): unknown {
		if (input instanceof Date) return input.toISOString();
		if (input instanceof Blob) return { size: input.size };
		if (Array.isArray(input)) return input.map(normalize);
		if (!isObject(input)) return input;
		return Object.fromEntries(
			Object.keys(input)
				.filter((key) => input[key] !== undefined)
				.sort()
				.map((key) => [key, normalize(input[key])])
		);
	}
	return JSON.stringify(normalize(value));
}

function normalizePersonaForImport(
	persona: DbPersonality | (Personality & { id?: string }),
	id: string
): DbPersonality {
	const now = Date.now();
	const source = structuredClone(persona) as Partial<DbPersonality>;
	return {
		...source,
		id,
		name: typeof source.name === "string" && source.name.trim() ? source.name : "Imported persona",
		image: typeof source.image === "string" ? source.image : "",
		description: typeof source.description === "string" ? source.description : "",
		prompt: typeof source.prompt === "string" ? source.prompt : "",
		aggressiveness: typeof source.aggressiveness === "number" ? source.aggressiveness : 0,
		sensuality: typeof source.sensuality === "number" ? source.sensuality : 0,
		independence: typeof source.independence === "number" ? source.independence : 50,
		nsfw: typeof source.nsfw === "boolean" ? source.nsfw : false,
		internetEnabled: typeof source.internetEnabled === "boolean" ? source.internetEnabled : false,
		roleplayEnabled: typeof source.roleplayEnabled === "boolean" ? source.roleplayEnabled : false,
		toneExamples: Array.isArray(source.toneExamples) ? source.toneExamples : [],
		tags: Array.isArray(source.tags) ? source.tags : [],
		category: source.category ?? "character",
		dateAdded: typeof source.dateAdded === "number" ? source.dateAdded : now,
		lastModified: typeof source.lastModified === "number" ? source.lastModified : now
	};
}

function createUniqueId(used: Set<string>, createId: () => string, prefix = ""): string {
	for (let attempt = 0; attempt < 100; attempt++) {
		const candidate = `${prefix}${createId()}`;
		if (candidate && !used.has(candidate)) {
			used.add(candidate);
			return candidate;
		}
	}
	throw new Error("Unable to generate a unique ID for the imported copy.");
}

function remapPersonaReference(id: string, map: Record<string, string>): string {
	if (RESERVED_PERSONA_REFERENCES.has(id)) return id;
	return map[id] ?? id;
}

function remapChatPersonas(source: DbChat, personaIdMap: Record<string, string>): DbChat {
	const chat: DbChat = {
		...source,
		content: source.content.map((message) =>
			message.personalityid
				? { ...message, personalityid: remapPersonaReference(message.personalityid, personaIdMap) }
				: message
		)
	};
	if (!chat.groupChat) return chat;

	chat.groupChat = structuredClone(chat.groupChat);
	chat.groupChat.participantIds = chat.groupChat.participantIds.map((id) => remapPersonaReference(id, personaIdMap));
	if (chat.groupChat.rpg?.turnOrder) {
		chat.groupChat.rpg.turnOrder = chat.groupChat.rpg.turnOrder.map((id) =>
			remapPersonaReference(id, personaIdMap)
		);
	}
	const guards = chat.groupChat.dynamic?.maxMessageGuardById;
	if (guards) {
		chat.groupChat.dynamic!.maxMessageGuardById = Object.fromEntries(
			Object.entries(guards).map(([id, value]) => [remapPersonaReference(id, personaIdMap), value])
		);
	}
	return chat;
}

function chatPersonaReferences(chat: DbChat): Set<string> {
	const references = new Set<string>();
	for (const message of chat.content) {
		if (message.personalityid && !RESERVED_PERSONA_REFERENCES.has(message.personalityid)) {
			references.add(message.personalityid);
		}
	}
	for (const id of chat.groupChat?.participantIds || []) {
		if (!RESERVED_PERSONA_REFERENCES.has(id)) references.add(id);
	}
	for (const id of chat.groupChat?.rpg?.turnOrder || []) {
		if (!RESERVED_PERSONA_REFERENCES.has(id)) references.add(id);
	}
	for (const id of Object.keys(chat.groupChat?.dynamic?.maxMessageGuardById || {})) {
		if (!RESERVED_PERSONA_REFERENCES.has(id)) references.add(id);
	}
	return references;
}

function assertUniqueSourceIds(entries: Array<{ id?: string }>, label: string): void {
	const seen = new Set<string>();
	for (const entry of entries) {
		if (typeof entry.id !== "string" || !entry.id) continue;
		if (seen.has(entry.id)) throw new Error(`Import contains duplicate ${label} ID “${entry.id}”.`);
		seen.add(entry.id);
	}
}

function parseStoredObjects(raw: string | undefined): Array<Record<string, any>> {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter(isObject) : [];
	} catch {
		return [];
	}
}

function parseStoredStrings(raw: string | undefined): string[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
	} catch {
		return [];
	}
}

function mergeStoredIds(
	existingRaw: string | undefined,
	importedRaw: string | undefined,
	map: Record<string, string>
): string | undefined {
	if (importedRaw === undefined) return undefined;
	const existing = parseStoredStrings(existingRaw);
	const imported = parseStoredStrings(importedRaw).map((id) => map[id] ?? id);
	return JSON.stringify([...new Set([...existing, ...imported])]);
}

function planRoleplaySettings(args: {
	settings: Record<string, string>;
	existingSettings: Record<string, string>;
	resolution: TakeoutConflictResolution;
	createId: () => string;
	conflicts: { roleplay: number };
	skipped: { roleplay: number };
}): Record<string, string> {
	const { settings, existingSettings, resolution, createId, conflicts, skipped } = args;
	const categoryKey = SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_CATEGORIES;
	const actionKey = SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_ACTIONS;
	const favoritesKey = SETTINGS_STORAGE_KEYS.ROLEPLAY_FAVORITE_ACTIONS;
	const importedCategories = parseStoredObjects(settings[categoryKey]);
	const importedActions = parseStoredObjects(settings[actionKey]);
	if (settings[categoryKey] === undefined && settings[actionKey] === undefined) return settings;

	let mergedCategories = parseStoredObjects(existingSettings[categoryKey]);
	const existingCategories = new Map(
		mergedCategories.filter((entry) => typeof entry.id === "string").map((entry) => [entry.id as string, entry])
	);
	const categoryIdMap: Record<string, string> = {};
	const usedCategoryIds = new Set(existingCategories.keys());

	for (const category of importedCategories) {
		const sourceId =
			typeof category.id === "string" && category.id
				? category.id
				: createUniqueId(usedCategoryIds, createId, "custom:");
		const existing = existingCategories.get(sourceId);
		if (existing && comparable(existing) === comparable({ ...category, id: sourceId })) {
			categoryIdMap[sourceId] = sourceId;
			skipped.roleplay++;
			continue;
		}

		let targetId = sourceId;
		if (existing) {
			conflicts.roleplay++;
			if (resolution === "copy") targetId = createUniqueId(usedCategoryIds, createId, "custom:");
			else mergedCategories = mergedCategories.filter((entry) => entry.id !== sourceId);
		}
		usedCategoryIds.add(targetId);
		categoryIdMap[sourceId] = targetId;
		mergedCategories.push({ ...category, id: targetId });
	}

	let mergedActions = parseStoredObjects(existingSettings[actionKey]);
	const existingActions = new Map(
		mergedActions.filter((entry) => typeof entry.id === "string").map((entry) => [entry.id as string, entry])
	);
	const actionIdMap: Record<string, string> = {};
	const usedActionIds = new Set(existingActions.keys());
	for (const action of importedActions) {
		const sourceId =
			typeof action.id === "string" && action.id ? action.id : createUniqueId(usedActionIds, createId, "custom-");
		const remappedCategory =
			typeof action.category === "string" ? (categoryIdMap[action.category] ?? action.category) : action.category;
		const candidate = { ...action, id: sourceId, category: remappedCategory };
		const existing = existingActions.get(sourceId);
		if (existing && comparable(existing) === comparable(candidate)) {
			actionIdMap[sourceId] = sourceId;
			skipped.roleplay++;
			continue;
		}

		let targetId = sourceId;
		if (existing) {
			conflicts.roleplay++;
			if (resolution === "copy") targetId = createUniqueId(usedActionIds, createId, "custom-");
			else mergedActions = mergedActions.filter((entry) => entry.id !== sourceId);
		}
		usedActionIds.add(targetId);
		actionIdMap[sourceId] = targetId;
		mergedActions.push({ ...candidate, id: targetId });
	}

	const planned = { ...settings };
	if (settings[categoryKey] !== undefined) planned[categoryKey] = JSON.stringify(mergedCategories);
	if (settings[actionKey] !== undefined) planned[actionKey] = JSON.stringify(mergedActions);
	if (settings[favoritesKey] !== undefined) {
		planned[favoritesKey] = JSON.stringify([
			...new Set([
				...parseStoredStrings(existingSettings[favoritesKey]),
				...parseStoredStrings(settings[favoritesKey]).map((id) => actionIdMap[id] ?? id)
			])
		]);
	}
	return planned;
}

export function planTakeoutImport(args: PlanTakeoutImportArgs): TakeoutImportPlan {
	const createId = args.createId ?? uuidv4;
	assertUniqueSourceIds((args.payload.personas || []) as Array<{ id?: string }>, "persona");
	assertUniqueSourceIds((args.payload.chats || []) as Array<{ id?: string }>, "chat");
	const existingPersonas = new Map(args.existingPersonas.map((persona) => [persona.id, persona]));
	const existingChats = new Map(args.existingChats.map((chat) => [chat.id, chat]));
	const personaIdMap: Record<string, string> = {};
	const chatIdMap: Record<string, string> = {};
	const skipped = { chats: 0, personas: 0, roleplay: 0 };
	const conflicts = { chats: 0, personas: 0, roleplay: 0 };
	const personas: DbPersonality[] = [];
	const usedPersonaIds = new Set(args.existingPersonas.map((persona) => persona.id));

	for (const source of args.payload.personas || []) {
		const sourceId = typeof source.id === "string" && source.id && source.id !== "-1" ? source.id : undefined;
		const initialId = sourceId ?? createUniqueId(usedPersonaIds, createId);
		const normalized = normalizePersonaForImport(source, initialId);
		const existing = sourceId ? existingPersonas.get(sourceId) : undefined;

		if (existing && comparable(existing) === comparable(normalized)) {
			personaIdMap[sourceId!] = sourceId!;
			skipped.personas++;
			continue;
		}
		let targetId = initialId;
		if (existing) {
			conflicts.personas++;
			if (args.resolution === "copy") targetId = createUniqueId(usedPersonaIds, createId);
		}
		usedPersonaIds.add(targetId);
		if (sourceId) personaIdMap[sourceId] = targetId;
		personas.push({ ...normalized, id: targetId });
	}

	const warnings: string[] = [];
	const candidateChats = (args.payload.chats || []).map(({ lostMedia = 0, ...chat }) => {
		if (lostMedia > 0) {
			warnings.push(
				`Chat “${chat.title || chat.id}” is missing ${describeMediaCount(lostMedia)} because its export file never contained them.`
			);
		}
		return chat;
	});
	const plannedChatInputs: Array<{ chat: DbChat; sourceId?: string; targetId: string }> = [];
	const usedChatIds = new Set(args.existingChats.map((chat) => chat.id));
	for (const chat of candidateChats) {
		const sourceId = typeof chat.id === "string" && chat.id ? chat.id : undefined;
		const initialId = sourceId ?? createUniqueId(usedChatIds, createId);
		const normalized = { ...chat, id: initialId };
		const existing = sourceId ? existingChats.get(sourceId) : undefined;
		if (existing && comparable(existing) === comparable(normalized)) {
			chatIdMap[sourceId!] = sourceId!;
			skipped.chats++;
			continue;
		}
		let targetId = initialId;
		if (existing) {
			conflicts.chats++;
			if (args.resolution === "copy") targetId = createUniqueId(usedChatIds, createId);
		}
		usedChatIds.add(targetId);
		if (sourceId) chatIdMap[sourceId] = targetId;
		plannedChatInputs.push({ chat: normalized, sourceId, targetId });
	}

	const chats = plannedChatInputs.map(({ chat, sourceId, targetId }) => {
		// A chat imported as a copy is a different chat, so its messages are different messages too.
		const isCopy = targetId !== sourceId;
		const content = isCopy ? chat.content.map((message) => ({ ...message, id: createMessageId() })) : chat.content;
		return remapChatPersonas({ ...chat, content, id: targetId }, personaIdMap);
	});
	const knownPersonaIds = new Set([
		...args.existingPersonas.map((persona) => persona.id),
		...personas.map((persona) => persona.id),
		...Object.values(personaIdMap)
	]);
	for (const chat of chats) {
		for (const personaId of chatPersonaReferences(chat)) {
			if (knownPersonaIds.has(personaId)) continue;
			warnings.push(
				`Chat “${chat.title || chat.id}” references persona ID “${personaId}”, which is not present in the import or destination.`
			);
		}
	}
	const existingSettings = args.existingSettings || {};
	const settings = planRoleplaySettings({
		settings: { ...(args.payload.settings || {}) },
		existingSettings,
		resolution: args.resolution,
		createId,
		conflicts,
		skipped
	});
	const pinnedPersonas = mergeStoredIds(
		existingSettings[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS],
		settings[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS],
		personaIdMap
	);
	const pinnedChats = mergeStoredIds(
		existingSettings[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS],
		settings[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS],
		chatIdMap
	);
	if (pinnedPersonas !== undefined) settings[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS] = pinnedPersonas;
	if (pinnedChats !== undefined) settings[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS] = pinnedChats;
	const pinnedModels = mergeStoredIds(
		existingSettings[SETTINGS_STORAGE_KEYS.PINNED_MODEL_IDS],
		settings[SETTINGS_STORAGE_KEYS.PINNED_MODEL_IDS],
		{}
	);
	if (pinnedModels !== undefined) settings[SETTINGS_STORAGE_KEYS.PINNED_MODEL_IDS] = pinnedModels;
	const loras = mergeStoredIds(
		existingSettings[SETTINGS_STORAGE_KEYS.LORAS],
		settings[SETTINGS_STORAGE_KEYS.LORAS],
		{}
	);
	if (loras !== undefined) settings[SETTINGS_STORAGE_KEYS.LORAS] = loras;

	return { chats, personas, settings, chatIdMap, personaIdMap, conflicts, skipped, warnings };
}
