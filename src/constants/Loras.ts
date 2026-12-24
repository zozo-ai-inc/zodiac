import { BUNDLED_MODEL_CATALOG } from "../backend-contract/bundled-model-catalog";
import type { ModelCatalog } from "../backend-contract/model-catalog";

/**
 * LoRA allowlist: a LoRA is usable only when its Civitai BaseModel is listed, on the image models with the same
 * architecture. Unlisted base models cannot be added. It comes from the backend, which skips every other LoRA.
 */
let loraBaseModels = BUNDLED_MODEL_CATALOG.loras.baseModels;

export function applyLoraCatalog(loras: ModelCatalog["loras"]): void {
	loraBaseModels = loras.baseModels;
}

export function loraArchitectureFromCivitaiBaseModel(baseModel: string | undefined): string | null {
	const normalized = baseModel?.trim().toLowerCase();
	return loraBaseModels.find(({ name }) => name.toLowerCase() === normalized)?.architecture ?? null;
}

export function isLoraBaseModelSupported(baseModel: string | undefined): boolean {
	return loraArchitectureFromCivitaiBaseModel(baseModel) !== null;
}

export function supportedLoraBaseModelLabels(): string[] {
	return loraBaseModels.map(({ name }) => name);
}
