import { BUNDLED_MODEL_CATALOG_SYNCED_AT } from "../backend-contract/bundled-model-catalog";
import type { ModelCatalog } from "../backend-contract/model-catalog";
import { applyImageCatalog } from "../constants/ImageModels";
import { applyLoraCatalog } from "../constants/Loras";
import { dispatchEmptyAppEvent } from "../events";
import { applyChatCatalog } from "../types/Models";
import { applyAttachmentLimits } from "../utils/attachments";
import { markCatalogFresh } from "../utils/catalogFreshness";
import { parseModelCatalog } from "../utils/modelCatalog";
import { applyMessageLimits } from "../utils/payloadLimits";

// The models and limits the app offers come from the backend, so that they can change without an app release. The app
// never waits for them: it starts on the last catalog it fetched, or on the one bundled with this release, and applies a
// newer one when it arrives ("model-catalog-updated").

const CACHE_STORAGE_KEY = "modelCatalog";
const REQUEST_TIMEOUT_MS = 10_000;
// A tab can stay open for days; coming back to one fetches the catalog again after this long.
const REFETCH_AFTER_MS = 60 * 60_000;

interface CachedCatalog {
	savedAt: string;
	// As the backend sent it, so that a later version of the app can read fields this one ignores.
	catalog: unknown;
}

let appliedResponse: string | null = null;
let hasFreshCatalog = false;
let lastFetchedAt = 0;

function applyModelCatalog(catalog: ModelCatalog): void {
	applyChatCatalog(catalog.chat);
	applyMessageLimits(catalog.messages);
	applyAttachmentLimits(catalog.attachments);
	applyImageCatalog(catalog.images);
	applyLoraCatalog(catalog.loras);
}

/** Must run before the components load, since they read the catalog as they are created. */
export function applyCachedModelCatalog(): void {
	try {
		const stored = localStorage.getItem(CACHE_STORAGE_KEY);
		if (!stored) return;

		const cached = JSON.parse(stored) as Partial<CachedCatalog> | null;
		// After an app update, the bundled catalog can be the newer one.
		if (!cached?.savedAt || !(Date.parse(cached.savedAt) >= Date.parse(BUNDLED_MODEL_CATALOG_SYNCED_AT))) return;

		const catalog = parseModelCatalog(cached.catalog);
		if (!catalog) return;
		applyModelCatalog(catalog);
		appliedResponse = JSON.stringify(cached.catalog);
	} catch (error) {
		console.warn("Ignoring an unreadable cached model catalog", error);
	}
}

async function fetchModelCatalog(): Promise<unknown> {
	// Loaded on demand because importing it creates the Supabase client, which tests of the catalog don't need.
	const { SUPABASE_URL } = await import("./SupabaseClient");
	// No sign-in is sent: the catalog is the same for everyone, and people on their own API key have no account.
	const response = await fetch(`${SUPABASE_URL}/functions/v1/get-model-catalog`, {
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});
	if (!response.ok) throw new Error(`Model catalog request failed: ${response.status}`);
	return await response.json();
}

export async function refreshModelCatalog(): Promise<void> {
	const previousFetch = lastFetchedAt;
	lastFetchedAt = Date.now();
	try {
		const raw = await fetchModelCatalog();
		const catalog = parseModelCatalog(raw);
		if (!catalog) throw new Error("Unusable model catalog");

		const response = JSON.stringify(raw);
		try {
			const cached: CachedCatalog = { savedAt: new Date().toISOString(), catalog: raw };
			localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(cached));
		} catch {
			// Storage is full or blocked; the catalog still applies to this page load.
		}

		const isFirstFreshCatalog = !hasFreshCatalog;
		hasFreshCatalog = true;
		markCatalogFresh();
		if (!isFirstFreshCatalog && response === appliedResponse) return;

		applyModelCatalog(catalog);
		appliedResponse = response;
		dispatchEmptyAppEvent("model-catalog-updated");
	} catch (error) {
		// Offline, or the backend is unavailable: the current catalog stays. The next return to the tab tries again.
		lastFetchedAt = previousFetch;
		console.warn("Could not refresh the model catalog", error);
	}
}

function refreshIfStale(): void {
	if (document.visibilityState !== "visible" || Date.now() - lastFetchedAt < REFETCH_AFTER_MS) return;
	void refreshModelCatalog();
}

export function initialize(): void {
	void refreshModelCatalog();
	document.addEventListener("visibilitychange", refreshIfStale);
	window.addEventListener("online", refreshIfStale);
}
