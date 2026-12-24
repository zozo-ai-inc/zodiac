try {
	// Decide migration before eager components write defaults or open startup UI.
	const { initializeDomainMigration } = await import("./services/DomainMigration.service");
	await initializeDomainMigration(async (deferOnboarding) => {
		const { applyCachedModelCatalog } = await import("./services/ModelCatalog.service");
		applyCachedModelCatalog();
		const { initializeApp } = await import("./app");
		await initializeApp({ deferOnboarding });
	});
	window.dispatchEvent(new Event("startup-succeeded"));
} catch (error) {
	// Handled in index.html, which also covers this file failing to load.
	window.dispatchEvent(new Event("startup-failed"));
	throw error;
}

export {};
