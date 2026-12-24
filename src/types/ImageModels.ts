import type { CatalogImageModel } from "../backend-contract/model-catalog";

export type ImageModelDefinition = CatalogImageModel;

export type ImageModelProvider = ImageModelDefinition["providers"][number];
export const ImageModelProvider = {
	GOOGLE: "GOOGLE",
	OPENROUTER: "OPENROUTER",
	EDGE: "EDGE"
} as const satisfies Record<ImageModelProvider, ImageModelProvider>;

export type ImagePromptType = ImageModelDefinition["promptType"];
export const ImagePromptType = {
	TAG: "TAG",
	SEMANTIC: "SEMANTIC"
} as const satisfies Record<ImagePromptType, ImagePromptType>;
