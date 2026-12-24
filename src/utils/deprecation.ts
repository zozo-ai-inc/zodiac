export function isDeprecated(model: { deprecationDate?: string }): boolean {
	if (!model.deprecationDate) return false;
	const deprecatedAt = Date.parse(model.deprecationDate);
	return Number.isFinite(deprecatedAt) && Date.now() >= deprecatedAt;
}
