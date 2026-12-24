import { isImageGenerationAvailable } from "../../services/Supabase.service";
import { dispatchAppEvent, onAppEvent } from "../../events";
import { getValidImageModel } from "../../constants/ImageModels";
import { SETTINGS_STORAGE_KEYS } from "../../constants/SettingsStorageKeys";
import { bindImageModelSelect } from "../../utils/imageModelSelect";

const imageEditModelSelector = document.querySelector<HTMLSelectElement>("#selectedImageEditingModel")!;
if (!imageEditModelSelector) {
	console.error("Image edit model selector component initialization failed");
	throw new Error("Missing DOM element: #selectedImageEditingModel");
}

// Dispatch event when model changes
imageEditModelSelector.addEventListener("change", () => {
	dispatchAppEvent("edit-model-changed", { model: imageEditModelSelector.value });
});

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

bindImageModelSelect(imageEditModelSelector, "editing", SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL);

// Initial check
void updateImageEditModelSelectorState();

onAppEvent("auth-state-changed", () => void updateImageEditModelSelectorState());
onAppEvent("subscription-updated", () => void updateImageEditModelSelectorState());
onAppEvent("image-generation-record-refreshed", () => void updateImageEditModelSelectorState());

/**
 * Get the currently selected image editing model
 */
export function getSelectedEditingModel(): string {
	return getValidImageModel(imageEditModelSelector.value, "editing");
}
