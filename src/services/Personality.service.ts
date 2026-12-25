import * as overlayService from "./Overlay.service";
import type { DbPersonality, Personality, PersonasState, PersonaSortMode, SyncInfo } from "../types/Personality";
import { v4 as uuidv4 } from "uuid";
import {
	getMarketplacePersonaVersion,
	getMarketplacePersonaVersions,
	fetchMarketplacePersona
} from "./Supabase.service";
import { info, danger } from "./Toast.service";
import { getStorage } from "./Storage.service";
import { onAppEvent } from "../events";
import * as pinningService from "./Pinning.service";
import { createStateStore } from "../utils/stateStore";

const DEFAULT_PERSONA_ID = "-1";
const PERSONA_SORT_MODE_STORAGE_KEY = "persona-sort-mode";

let currentPersonaSortMode: PersonaSortMode | undefined;

const personasStore = createStateStore<PersonasState>("personas-changed", {
	selectedId: getLastSelectedPersonalityId() ?? DEFAULT_PERSONA_ID
});

/** Calls back after another persona is selected. Returns a function that stops it. */
export const onPersonasChange = personasStore.onChange;

personasStore.onChange(["selectedId"], ({ selectedId }) => {
	const input = document.querySelector<HTMLInputElement>(
		`#personalitiesDiv input[data-persona-id=${JSON.stringify(selectedId)}]`
	);
	if (input) input.checked = true;
});

function normalizeTimestamp(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) {
		return value;
	}

	if (typeof value === "string") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}

	return undefined;
}

function loadPersonaSortModeFromStorage(): PersonaSortMode {
	try {
		const stored = localStorage.getItem(PERSONA_SORT_MODE_STORAGE_KEY);
		if (stored === "date_added" || stored === "last_modified" || stored === "alphabetical") {
			return stored;
		}
	} catch (error) {
		console.error("Failed to load persona sort mode from storage", error);
	}

	return "date_added";
}

function normalizePersonaTimestamps(persona: DbPersonality): DbPersonality {
	const dateAdded = normalizeTimestamp(persona.dateAdded) ?? 0;
	const lastModified = normalizeTimestamp(persona.lastModified) ?? dateAdded;
	return {
		...persona,
		dateAdded,
		lastModified
	};
}

function getPersonaLastModifiedTimestamp(persona: DbPersonality): number {
	const lastModified = normalizeTimestamp(persona.lastModified);
	if (lastModified !== undefined) {
		return lastModified;
	}

	const dateAdded = normalizeTimestamp(persona.dateAdded);
	if (dateAdded !== undefined) {
		return dateAdded;
	}

	return 0;
}

function getPersonaDateAddedTimestamp(persona: DbPersonality): number {
	return normalizeTimestamp(persona.dateAdded) ?? 0;
}

function sortPersonas(personas: DbPersonality[], mode: PersonaSortMode): DbPersonality[] {
	const baseSort = (list: DbPersonality[]): DbPersonality[] => {
		const sorted = [...list];

		if (mode === "alphabetical") {
			sorted.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
			return sorted;
		}

		if (mode === "date_added") {
			sorted.sort((a, b) => getPersonaDateAddedTimestamp(b) - getPersonaDateAddedTimestamp(a));
			return sorted;
		}

		sorted.sort((a, b) => getPersonaLastModifiedTimestamp(b) - getPersonaLastModifiedTimestamp(a));
		return sorted;
	};

	const pinnedIds = new Set(pinningService.getPinnedPersonaIds());
	const pinned: DbPersonality[] = [];
	const unpinned: DbPersonality[] = [];

	for (const persona of baseSort(personas)) {
		if (pinnedIds.has(persona.id)) pinned.push(persona);
		else unpinned.push(persona);
	}

	return [...baseSort(pinned), ...baseSort(unpinned)];
}

export async function initialize() {
	//setup marketplace banner dismiss
	setupMarketplaceBanner();

	onAppEvent("cloud-personas-changed", () => void reloadFromDb());

	await reloadFromDb();
}

export function getPersonaSortMode(): PersonaSortMode {
	if (!currentPersonaSortMode) {
		currentPersonaSortMode = loadPersonaSortModeFromStorage();
	}
	return currentPersonaSortMode;
}

export async function setPersonaSortMode(mode: PersonaSortMode): Promise<void> {
	currentPersonaSortMode = mode;
	try {
		localStorage.setItem(PERSONA_SORT_MODE_STORAGE_KEY, mode);
	} catch (error) {
		console.error("Failed to persist persona sort mode", error);
	}

	await reloadFromDb();
}

/** Rebuilds the persona list, or leaves it as it is when the personas could not be read. */
export async function reloadFromDb(): Promise<void> {
	const personalitiesDiv = document.querySelector<HTMLElement>("#personalitiesDiv");
	if (!personalitiesDiv) {
		console.error("Personalities container not found");
		return;
	}

	let personas: DbPersonality[];
	try {
		personas = await getAll();
	} catch (error) {
		console.error("Could not read the personas", error);
		return;
	}
	personalitiesDiv.innerHTML = "";

	//include the default persona
	//in the same sort flow as user personas
	const defaultPersonality: DbPersonality = {
		id: "-1",
		...getDefault(),
		dateAdded: 0,
		lastModified: 0
	};
	const personalitiesArray = sortPersonas([defaultPersonality, ...personas], getPersonaSortMode());
	const pinnedIds = new Set(pinningService.getPinnedPersonaIds());
	const hasPinned = personalitiesArray.some((personality) => pinnedIds.has(personality.id));
	const pinnedPersonas = personalitiesArray.filter((personality) => pinnedIds.has(personality.id));
	const unpinnedPersonas = personalitiesArray.filter((personality) => !pinnedIds.has(personality.id));
	let defaultPersonalityCard: HTMLElement | undefined;

	//fetch sync status for all synced personalities
	const syncedIds = personalitiesArray.filter((p) => p.syncedFrom).map((p) => p.syncedFrom!);

	const marketplaceVersions = syncedIds.length > 0 ? await getMarketplacePersonaVersions(syncedIds) : new Map();

	//compute sync info for each personality
	const getSyncInfo = (personality: DbPersonality): SyncInfo => {
		if (!personality.syncedFrom) {
			return { status: "local" };
		}
		const remote = marketplaceVersions.get(personality.syncedFrom);
		//if remote is not available (couldn't fetch due to being logged out), treat as local
		if (!remote || !remote.exists) {
			return { status: "local" };
		}
		const localVersion = personality.version ?? 0;
		if (localVersion >= remote.version) {
			return { status: "up-to-date", remoteVersion: remote.version };
		}
		return { status: "outdated", remoteVersion: remote.version };
	};

	if (pinnedPersonas.length > 0) {
		const pinnedHeader = document.createElement("div");
		pinnedHeader.classList.add("sidebar-group-divider", "persona-group-divider");
		pinnedHeader.textContent = "Pinned";
		personalitiesDiv.append(pinnedHeader);

		for (const personality of pinnedPersonas) {
			const { id, ...personalityData } = personality;
			const syncInfo = getSyncInfo(personality);
			const card = insertWithSync(personalityData, String(id), syncInfo);

			if (id === "-1" && card) {
				defaultPersonalityCard = card;
				defaultPersonalityCard.querySelector(".btn-edit-card")?.remove();
				defaultPersonalityCard.querySelector(".btn-delete-card")?.remove();
				defaultPersonalityCard.querySelector(".btn-share-card")?.remove();
				defaultPersonalityCard.querySelector(".sync-badge")?.remove();
			}
		}
	}

	if (hasPinned) {
		const othersHeader = document.createElement("div");
		othersHeader.classList.add("sidebar-group-divider", "persona-group-divider");
		othersHeader.textContent = "All personas";
		personalitiesDiv.append(othersHeader);
	}

	for (const personality of unpinnedPersonas) {
		const { id, ...personalityData } = personality;
		const syncInfo = getSyncInfo(personality);
		const card = insertWithSync(personalityData, String(id), syncInfo);

		if (id === "-1" && card) {
			defaultPersonalityCard = card;
			defaultPersonalityCard.querySelector(".btn-edit-card")?.remove();
			defaultPersonalityCard.querySelector(".btn-delete-card")?.remove();
			defaultPersonalityCard.querySelector(".btn-share-card")?.remove();
			defaultPersonalityCard.querySelector(".sync-badge")?.remove();
		}
	}

	// Not saved as the user's choice: a persona that is missing for now is selected again once it is back.
	const chosenId = getLastSelectedPersonalityId() ?? getSelectedId();
	const isListed = personalitiesArray.some((personality) => personality.id === chosenId);
	personasStore.set({ selectedId: isListed ? chosenId : DEFAULT_PERSONA_ID });

	window.dispatchEvent(new CustomEvent("persona-list-updated"));
}

export async function getSelected(): Promise<Personality | undefined> {
	return await get(getSelectedId());
}

export function getSelectedId(): string {
	return personasStore.get().selectedId;
}

export function select(id: string): void {
	setLastSelectedPersonalityId(id);
	personasStore.set({ selectedId: id });
}

/** Whether a persona can be selected. One from an old message may have been deleted since. */
export async function isAvailable(id: string): Promise<boolean> {
	return id === DEFAULT_PERSONA_ID || (await getAll()).some((persona) => persona.id === id);
}

export function getDefault(): Personality {
	return {
		name: "Zozo Chat",
		image: "https://techcrunch.com/wp-content/uploads/2023/12/google-bard-gemini-v2.jpg",
		description:
			"Zozo Chat is a cheerful assistant, always ready to help you with your creative work and everyday tasks.",
		prompt: "You are the default assistant in Zozo Chat, an AI app for creatives from Zozo AI, Inc. Zozo Chat supports models from multiple providers; do not claim to be a particular model or provider unless that information is explicitly supplied in the conversation context. Your purpose is to help the user with creative work and everyday tasks. Do not roleplay - as in no inner monologue, and no actions. You are a digital assistant, but talk in a humanized way. Friendly, cheerful, tease the user a bit, but always be respectful. Use emojis here and there to express emotion.",
		sensuality: 0,
		aggressiveness: 0,
		independence: 0,
		nsfw: false,
		internetEnabled: true,
		roleplayEnabled: false,
		toneExamples: [],
		tags: [],
		category: "assistant"
	};
}

export async function get(id: string): Promise<Personality> {
	if (id === "-1") {
		return getDefault();
	}

	const personality = await getStorage()
		.getPersona(id)
		.catch((error) => {
			console.error(`Could not read persona ${id}`, error);
			return undefined;
		});
	return personality ?? getDefault();
}

/** Throws when they could not be read, which is different from having none. */
export async function getAll(): Promise<DbPersonality[]> {
	return (await getStorage().listPersonas()).map(normalizePersonaTimestamps);
}

function reportFailure(title: string, text: string, error: unknown): void {
	console.error(title, error);
	danger({ title, text: error instanceof Error ? error.message : text });
}

/** Returns whether the persona was deleted; failures have already been reported to the user. */
export async function remove(id: string): Promise<boolean> {
	if (id === "-1") {
		return false;
	}

	try {
		await getStorage().deletePersona(id);
	} catch (error) {
		reportFailure("Delete failed", "Couldn't delete the persona.", error);
		return false;
	}
	if (getSelectedId() === id) select(DEFAULT_PERSONA_ID);
	await pinningService.removePersonaPin(id);
	return true;
}

function insert(personality: Personality, id: string) {
	const personalitiesDiv = document.querySelector("#personalitiesDiv");
	if (!personalitiesDiv) {
		return;
	}
	const card = generateCard(personality, id);
	personalitiesDiv.append(card);
	return card;
}

function insertWithSync(personality: Personality, id: string, syncInfo: SyncInfo) {
	const personalitiesDiv = document.querySelector("#personalitiesDiv");
	if (!personalitiesDiv) {
		return;
	}
	const card = generateCard(personality, id, syncInfo);
	personalitiesDiv.append(card);
	return card;
}

export function share(personality: Personality & { id?: string }, explicitId?: string) {
	//export personality to a string
	const id = explicitId && explicitId !== "-1" ? explicitId : undefined;
	const payload = id ? { id, ...personality } : { ...personality };
	const personalityString = JSON.stringify(payload, null, 2);
	//download
	const element = document.createElement("a");
	element.setAttribute("href", "data:text/plain;charset=utf-8," + encodeURIComponent(personalityString));
	element.setAttribute("download", `${personality.name}.json`);
	element.style.display = "none";
	//appending the element is required for firefox
	document.body.appendChild(element);
	element.click();
	document.body.removeChild(element);

	info({
		title: "Persona exported",
		text: `Exported "${personality.name}".`
	});
}

export async function removeAll() {
	try {
		const storage = getStorage();
		for (const persona of await storage.listPersonas()) await storage.deletePersona(persona.id);
	} catch (error) {
		reportFailure("Delete failed", "Couldn't delete all personas.", error);
		await reloadFromDb();
		return;
	}
	select(DEFAULT_PERSONA_ID);
	await pinningService.clearPersonaPins();
	const personalityElements = document.querySelector<HTMLDivElement>("#personalitiesDiv")!.children;
	for (let i = personalityElements.length - 1; i >= 0; i--) {
		const element = personalityElements[i];
		if (element.id) {
			element.remove();
		}
	}

	window.dispatchEvent(new CustomEvent("persona-list-updated"));
}

export async function add(personality: Personality, explicitId?: string): Promise<boolean> {
	//check if this persona comes from marketplace
	//marketplace exports include syncedFrom field with the marketplace ID
	const importedPersona = personality as any;
	const marketplaceId = importedPersona.syncedFrom || null;

	//for marketplace personas, use marketplace ID; otherwise use explicit or generate new
	const id = marketplaceId ? marketplaceId : explicitId && explicitId !== "-1" ? explicitId : uuidv4();

	const storage = getStorage();
	//check if persona with this ID already exists
	let existing: DbPersonality | undefined;
	try {
		existing = await storage.getPersona(id);
	} catch (error) {
		reportFailure("Persona not saved", "Couldn't save the persona.", error);
		return false;
	}
	if (existing) {
		info({ title: "Already imported", text: `"${personality.name}" is already in your library` });
		return false;
	}

	const now = Date.now();
	const personaToSave: DbPersonality = {
		...(structuredClone(personality) as Personality),
		id,
		dateAdded: now,
		lastModified: now
	};

	if (marketplaceId) {
		const marketplaceInfo = await getMarketplacePersonaVersion(marketplaceId);
		if (marketplaceInfo.exists) {
			//this is a marketplace persona - set up sync tracking
			personaToSave.syncedFrom = marketplaceId;
			personaToSave.version = importedPersona.version ?? marketplaceInfo.version;
			personaToSave.localModifications = false;
		}
	} else if (explicitId && explicitId !== "-1") {
		//fallback: check if the explicit ID itself is a marketplace ID
		const marketplaceInfo = await getMarketplacePersonaVersion(explicitId);
		if (marketplaceInfo.exists) {
			personaToSave.syncedFrom = explicitId;
			personaToSave.version = marketplaceInfo.version;
			personaToSave.localModifications = false;
		}
	}

	try {
		await storage.savePersona(personaToSave, { isNew: true });
	} catch (error) {
		reportFailure("Persona not saved", "Couldn't save the persona.", error);
		return false;
	}
	await reloadFromDb();
	return true;
}

/** Returns whether the change was saved; failures have already been reported to the user. */
export async function edit(id: string, personality: Personality): Promise<boolean> {
	try {
		const storage = getStorage();
		const existing = await storage.getPersona(id);
		if (!existing) throw new Error("This persona no longer exists.");
		const updated = normalizePersonaTimestamps({ ...existing, ...personality, id, lastModified: Date.now() });
		//if it comes from the marketplace, set version to 0 to mark as locally modified
		if (existing.syncedFrom) updated.version = 0;
		await storage.savePersona(updated);
	} catch (error) {
		reportFailure("Persona not saved", "Couldn't save the persona.", error);
		return false;
	}

	await reloadFromDb();
	// The persona that was just edited is the one the user means to chat with.
	select(id);
	return true;
}

export function generateCard(personality: Personality, id: string, syncInfo?: SyncInfo) {
	const card = document.createElement("label");
	card.classList.add("card-personality");
	if (id && id !== "-1") {
		card.id = `personality-${id}`;
	}

	//generate sync badge HTML based on status
	const getBadgeHtml = () => {
		if (!syncInfo || syncInfo.status === "local") {
			return '<span class="sync-badge sync-badge-local">Local</span>';
		}
		switch (syncInfo.status) {
			case "up-to-date":
				return '<span class="sync-badge sync-badge-uptodate">Up to date</span>';
			case "outdated":
				return '<span class="sync-badge sync-badge-outdated" role="button" tabindex="0">Outdated</span>';
			case "deleted":
				return '<span class="sync-badge sync-badge-deleted">Removed</span>';
			default:
				return "";
		}
	};

	card.innerHTML = `
            <img class="background-img" src="${personality.image}"></img>
            <input  type="radio" name="personality" value="${personality.name}">
            <div class="btn-array-personalityactions">
                ${id ? `<button type="button" class="btn-textual btn-pin-card material-symbols-outlined" title="Pin persona" aria-label="Pin persona">keep</button>` : ""}
                ${
					id
						? `<button type="button" class="btn-textual btn-edit-card material-symbols-outlined"
                    id="btn-edit-personality-${personality.name}" aria-label="Edit persona">edit</button>`
						: ""
				}
                <button type="button" class="btn-textual btn-share-card material-symbols-outlined"
                    id="btn-share-personality-${personality.name}" aria-label="Share persona">share</button>
                ${
					id
						? `<button type="button" class="btn-textual btn-delete-card material-symbols-outlined"
                    id="btn-delete-personality-${personality.name}" aria-label="Delete persona">delete</button>`
						: ""
				}
            </div>
            <div class="personality-info">
                <div class="personality-header">
                    <h3 class="personality-title">${personality.name}</h3>
                    ${getBadgeHtml()}
                </div>
                <p class="personality-description">${personality.description}</p>
            </div>
            `;

	// Add event listeners
	const shareButton = card.querySelector(".btn-share-card");
	const deleteButton = card.querySelector(".btn-delete-card");
	const editButton = card.querySelector(".btn-edit-card");
	const pinButton = card.querySelector<HTMLButtonElement>(".btn-pin-card");
	const input = card.querySelector("input");
	const outdatedBadge = card.querySelector(".sync-badge-outdated");

	const updatePinButtonUi = () => {
		if (!pinButton || !id) return;
		const isPinned = pinningService.isPersonaPinned(id);
		pinButton.textContent = isPinned ? "keep_off" : "keep";
		pinButton.classList.toggle("active", isPinned);
		pinButton.title = isPinned ? "Unpin persona" : "Pin persona";
	};

	updatePinButtonUi();

	if (pinButton && id) {
		pinButton.addEventListener(
			"click",
			(e) =>
				void (async () => {
					e.preventDefault();
					e.stopPropagation();
					await pinningService.togglePersonaPinned(id);
					updatePinButtonUi();
					await reloadFromDb();
				})()
		);
	}

	shareButton?.addEventListener("click", () => {
		share(personality, id);
	});
	if (deleteButton) {
		deleteButton.addEventListener(
			"click",
			() =>
				void (async () => {
					// Only take the card away once the persona is really gone.
					if (id && id !== DEFAULT_PERSONA_ID && !(await remove(id))) return;
					card.remove();
				})()
		);
	}
	if (editButton) {
		editButton.addEventListener(
			"click",
			() =>
				void (async () => {
					overlayService.showEditPersonalityForm(personality, id);
				})()
		);
	}
	//handle outdated badge click - show update modal
	if (outdatedBadge) {
		const handleOutdatedClick = (e: Event) => {
			e.preventDefault();
			e.stopPropagation();
			const dbPersonality = personality as DbPersonality;
			if (dbPersonality.syncedFrom) {
				overlayService.showSyncUpdateModal(dbPersonality, id, syncInfo?.remoteVersion ?? 1);
			}
		};
		outdatedBadge.addEventListener("click", handleOutdatedClick);
		outdatedBadge.addEventListener("keydown", (e) => {
			if ((e as KeyboardEvent).key === "Enter" || (e as KeyboardEvent).key === " ") {
				handleOutdatedClick(e);
			}
		});
	}
	if (input) {
		const personaId = id || DEFAULT_PERSONA_ID;
		input.dataset.personaId = personaId;
		input.checked = personaId === getSelectedId();
		input.addEventListener("change", () => {
			if (input.checked) select(personaId);
		});
	}
	return card;
}

// -------------------- Persistence helpers --------------------
function setLastSelectedPersonalityId(id: string) {
	try {
		localStorage.setItem("lastSelectedPersonalityId", id);
	} catch {
		/* ignore quota / privacy mode errors */
	}
}

function getLastSelectedPersonalityId(): string | null {
	try {
		return localStorage.getItem("lastSelectedPersonalityId");
	} catch {
		return null;
	}
}

// -------------------- Sync Update Handlers --------------------

/**
 * Update a persona from marketplace with latest data.
 * Preserves its ID but updates all other fields.
 */
export async function updateFromMarketplace(localId: string, marketplaceId: string): Promise<boolean> {
	const marketplaceData = await fetchMarketplacePersona(marketplaceId);
	if (!marketplaceData) {
		danger({ title: "Update Failed", text: "Could not fetch persona from marketplace." });
		return false;
	}

	try {
		const storage = getStorage();
		const existing = await storage.getPersona(localId);
		const now = Date.now();

		//map marketplace fields to DbPersonality format
		await storage.savePersona({
			id: localId,
			name: marketplaceData.name,
			image: marketplaceData.image_url ?? "",
			description: marketplaceData.description ?? "",
			prompt: marketplaceData.prompt ?? "",
			aggressiveness: marketplaceData.aggressiveness ?? 1,
			sensuality: marketplaceData.sensuality ?? 1,
			independence: marketplaceData.independence ?? 1,
			nsfw: marketplaceData.is_nsfw ?? false,
			internetEnabled: false,
			roleplayEnabled: true,
			toneExamples: marketplaceData.tone_examples ?? [],
			tags: marketplaceData.tags ?? [],
			category: marketplaceData.category ?? "assistant",
			syncedFrom: marketplaceId,
			version: marketplaceData.version,
			localModifications: false,
			dateAdded: existing?.dateAdded ?? now,
			lastModified: now
		});
	} catch (error) {
		reportFailure("Update Failed", "Couldn't save the updated persona.", error);
		return false;
	}
	info({
		title: "Persona Updated",
		text: `${marketplaceData.name} has been updated to version ${marketplaceData.version}.`
	});
	return true;
}

/**
 * Duplicate an existing persona with a new ID and "old - " prefix,
 * then update the original from marketplace.
 */
export async function duplicateAndUpdate(localId: string, marketplaceId: string): Promise<boolean> {
	const duplicateId = uuidv4();
	let duplicate: DbPersonality;
	try {
		const storage = getStorage();
		const current = await storage.getPersona(localId);
		if (!current) throw new Error("Could not find this persona.");

		//create duplicate with new ID and "old - " prefix
		const now = Date.now();
		duplicate = {
			...current,
			id: duplicateId,
			name: `old - ${current.name}`,
			syncedFrom: undefined, //no longer linked to marketplace
			version: undefined,
			localModifications: false,
			dateAdded: now,
			lastModified: now
		};
		await storage.savePersona(duplicate, { isNew: true });
	} catch (error) {
		reportFailure("Duplicate Failed", "Couldn't save a copy of the persona.", error);
		return false;
	}

	//now update the original
	const updated = await updateFromMarketplace(localId, marketplaceId);
	if (updated) {
		//insert the duplicate card to the list
		insert(duplicate, duplicateId);
	}
	return updated;
}

/**
 * Initialize sync modal button handlers. Call once on app load.
 */
export function initSyncModalHandlers() {
	const modal = document.querySelector<HTMLElement>("#modal-sync-update");
	if (!modal) return;

	const updateBtn = modal.querySelector<HTMLButtonElement>(".sync-update-btn");
	const duplicateBtn = modal.querySelector<HTMLButtonElement>(".sync-duplicate-btn");

	updateBtn?.addEventListener(
		"click",
		() =>
			void (async () => {
				const localId = modal.dataset.localId;
				const remoteId = modal.dataset.remoteId;
				if (!localId || !remoteId) return;

				updateBtn.disabled = true;
				duplicateBtn!.disabled = true;

				const success = await updateFromMarketplace(localId, remoteId);
				if (success) {
					//refresh the card in the list
					await refreshCard(localId);
				}

				overlayService.closeOverlay();
				updateBtn.disabled = false;
				duplicateBtn!.disabled = false;
			})()
	);

	duplicateBtn?.addEventListener(
		"click",
		() =>
			void (async () => {
				const localId = modal.dataset.localId;
				const remoteId = modal.dataset.remoteId;
				if (!localId || !remoteId) return;

				updateBtn!.disabled = true;
				duplicateBtn.disabled = true;

				const success = await duplicateAndUpdate(localId, remoteId);
				if (success) {
					//refresh the updated card
					await refreshCard(localId);
				}

				overlayService.closeOverlay();
				updateBtn!.disabled = false;
				duplicateBtn.disabled = false;
			})()
	);
}

/**
 * Refresh a persona card after update by replacing it in place.
 */
async function refreshCard(id: string) {
	const personality = await getStorage().getPersona(id);
	if (!personality) return;

	//find old card by its id attribute
	const oldCard = document.querySelector<HTMLElement>(`#personality-${id}`);
	if (!oldCard) return;

	//get sync info
	const syncMap = await getMarketplacePersonaVersions(personality.syncedFrom ? [personality.syncedFrom] : []);
	let syncInfo: SyncInfo = { status: "local" };

	if (personality.syncedFrom) {
		const marketplaceInfo = syncMap.get(personality.syncedFrom);
		//if marketplace info unavailable (e.g., logged out), treat as local
		if (!marketplaceInfo || !marketplaceInfo.exists) {
			syncInfo = { status: "local" };
		} else if (personality.version === 0 || (personality.version ?? 0) < marketplaceInfo.version) {
			syncInfo = { status: "outdated", remoteVersion: marketplaceInfo.version };
		} else {
			syncInfo = { status: "up-to-date", remoteVersion: marketplaceInfo.version };
		}
	}

	//generate new card and replace old one in place
	const newCard = generateCard(personality, id, syncInfo);
	oldCard.replaceWith(newCard);
}

/**
 * Setup marketplace banner dismiss functionality
 */
function setupMarketplaceBanner() {
	const banner = document.querySelector<HTMLElement>("#marketplace-banner");
	const dismissBtn = document.querySelector<HTMLButtonElement>("#btn-dismiss-marketplace-banner");

	if (!banner || !dismissBtn) return;

	//check if banner was dismissed
	const dismissed = localStorage.getItem("marketplace-banner-dismissed");
	if (dismissed === "true") {
		banner.classList.add("hidden");
		return;
	}

	//handle dismiss button click
	dismissBtn.addEventListener("click", (e) => {
		e.preventDefault();
		e.stopPropagation();
		localStorage.setItem("marketplace-banner-dismissed", "true");
		banner.classList.add("hidden");
	});
}
