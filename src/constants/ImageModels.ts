import { BUNDLED_MODEL_CATALOG } from "../backend-contract/bundled-model-catalog";
import type { ModelCatalog } from "../backend-contract/model-catalog";
import type { ImageModelDefinition } from "../types/ImageModels";
import { isDeprecated } from "../utils/deprecation";

// The model catalog comes from the backend (see ModelCatalog.service.ts), so these are replaced when a newer one is
// applied. Importers always see the current values; don't copy them into module-level constants.
export let IMAGE_MODELS: ImageModelDefinition[] = [];
export let DEFAULT_IMAGE_MODEL = "";
export let DEFAULT_IMAGE_EDIT_MODEL = "";

export function applyImageCatalog({ models, defaults }: ModelCatalog["images"]): void {
	// A retired model stays listed for its label and its replacement, but no longer generates or edits, which is what
	// every place that offers or runs one asks for.
	IMAGE_MODELS = models.map((model) =>
		isDeprecated(model) ? { ...model, generation: false, editing: false } : model
	);
	DEFAULT_IMAGE_MODEL = defaults.generation;
	DEFAULT_IMAGE_EDIT_MODEL = defaults.editing;
}

applyImageCatalog(BUNDLED_MODEL_CATALOG.images);

/** The pick itself while it is offered, else its replacement, else the default. */
export function getValidImageModel(pick: string | null, capability: "generation" | "editing"): string {
	const isOffered = (id: string | null | undefined) =>
		IMAGE_MODELS.some((model) => model.id === id && model[capability]);
	if (pick && isOffered(pick)) return pick;

	const replacement = IMAGE_MODELS.find((model) => model.id === pick)?.replacementModel;
	if (replacement && isOffered(replacement)) return replacement;
	return capability === "generation" ? DEFAULT_IMAGE_MODEL : DEFAULT_IMAGE_EDIT_MODEL;
}
