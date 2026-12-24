import { isImageGenerationAvailable } from "../../services/Supabase.service";
import { getSettings } from "../../services/Settings.service";
import { onAppEvent } from "../../events";
import { bindImageModelSelect } from "../../utils/imageModelSelect";

const imageEditModelSelector = document.querySelector<HTMLSelectElement>("#selectedImageEditingModel")!;
if (!imageEditModelSelector) {
	console.error("Image edit model selector component initialization failed");
	throw new Error("Missing DOM element: #selectedImageEditingModel");
}

async function updateImageEditModelSelectorState() {
	const imageGenStatus = await isImageGenerationAvailable();

	// Image edit model selector is always enabled when image generation is available
	if (imageGenStatus.enabled) {
		imageEditModelSelector.disabled = false;
		imageEditModelSelector.style.opacity = "1";
		imageEditModelSelector.style.cursor = "initial";
		imageEditModelSelector.title = "";
	} else {
		imageEditModelSelector.disabled = true;
		imageEditModelSelector.style.opacity = "0.6";
		imageEditModelSelector.style.cursor = "not-allowed";
		imageEditModelSelector.title = "Image editing not available";
	}
}

bindImageModelSelect(imageEditModelSelector, "editing", "imageEditModel");

// Initial check
void updateImageEditModelSelectorState();

onAppEvent("auth-state-changed", () => void updateImageEditModelSelectorState());
onAppEvent("subscription-updated", () => void updateImageEditModelSelectorState());
onAppEvent("image-generation-record-refreshed", () => void updateImageEditModelSelectorState());

/**
 * Get the currently selected image editing model
 */
export function getSelectedEditingModel(): string {
	return getSettings().imageEditModel;
}
