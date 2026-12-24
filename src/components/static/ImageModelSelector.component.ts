import { SETTINGS_STORAGE_KEYS } from "../../constants/SettingsStorageKeys";
import { isImageGenerationAvailable } from "../../services/Supabase.service";
import { onAppEvent } from "../../events";
import { bindImageModelSelect } from "../../utils/imageModelSelect";

const imageModelSelector = document.querySelector<HTMLSelectElement>("#selectedImageModel")!;
if (!imageModelSelector) {
	console.error("Image model selector component initialization failed");
	throw new Error("Missing DOM element: #selectedImageModel");
}

async function updateImageModelSelectorState() {
	// Check if image generation is available based on current user settings
	const { enabled: isAvailable } = await isImageGenerationAvailable();

	// Enable/disable the selector based on availability
	imageModelSelector.disabled = !isAvailable;

	// Add visual indication when disabled
	if (isAvailable) {
		imageModelSelector.style.opacity = "1";
		imageModelSelector.style.cursor = "pointer";
		imageModelSelector.title = "";
	} else {
		imageModelSelector.style.opacity = "0.6";
		imageModelSelector.style.cursor = "not-allowed";
		imageModelSelector.title = "Image generation not available with current settings";
	}
}

bindImageModelSelect(imageModelSelector, "generation", SETTINGS_STORAGE_KEYS.IMAGE_MODEL);

// Update state on initialization
void updateImageModelSelectorState();

// Listen for auth and subscription changes
onAppEvent("auth-state-changed", () => void updateImageModelSelectorState());
onAppEvent("subscription-updated", () => void updateImageModelSelectorState());
onAppEvent("image-generation-record-refreshed", () => void updateImageModelSelectorState());
