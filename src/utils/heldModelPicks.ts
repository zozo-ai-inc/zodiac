// A saved model pick can be newer than the catalog this page started with: cloud sync brings picks from devices that
// already have a newer one. Until a fresh catalog has arrived, "not listed" therefore doesn't mean "gone", so the pick is
// held here while a stand-in is shown, instead of being replaced for good.
const heldPicks = new Map<string, string>();
let isCatalogFresh = false;

/** Called once a catalog was fetched from the backend: from then on, a pick it doesn't list is really gone. */
export function markCatalogFresh(): void {
	isCatalogFresh = true;
}

/** Holds a saved pick that is about to be replaced. Returns true if it is held, and its stand-in must not be saved. */
export function holdModelPick(storageKey: string, pick: string): boolean {
	if (isCatalogFresh) return false;
	heldPicks.set(storageKey, pick);
	return true;
}

/**
 * Returns the held pick and lets go of it: to select it now that it may be listed, or because another pick took its place
 * (chosen by the user, or loaded from storage).
 */
export function takeHeldModelPick(storageKey: string): string | null {
	const pick = heldPicks.get(storageKey) ?? null;
	heldPicks.delete(storageKey);
	return pick;
}
