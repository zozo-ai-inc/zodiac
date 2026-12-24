let isFresh = false;

/** Called once a catalog was fetched from the backend: from then on, a model it doesn't list is really gone. */
export function markCatalogFresh(): void {
	isFresh = true;
}

/** False while the page runs on the bundled or cached catalog, which can be older than a saved model pick. */
export function isCatalogFresh(): boolean {
	return isFresh;
}
