import { isImageGenerationAvailable } from "../../services/Supabase.service";
import { getComposer, onComposerChange, updateComposer } from "../../services/Composer.service";
import { onAppEvent } from "../../events";

const imageEditingButton = document.querySelector<HTMLButtonElement>("#btn-edit");
if (!imageEditingButton) {
	console.error("Image button component initialization failed");
	throw new Error("Missing DOM element: #btn-edit");
}

const isActive = () => getComposer().imageMode === "editing";

imageEditingButton.addEventListener("click", () => {
	updateComposer({ imageMode: isActive() ? null : "editing" });
});
onComposerChange(["imageMode"], () => imageEditingButton.classList.toggle("btn-toggled", isActive()));

// Listen for auth and subscription changes
onAppEvent("auth-state-changed", () => {
	void updateImageEditingState();
});
onAppEvent("subscription-updated", () => {
	void updateImageEditingState();
});

async function updateImageEditingState() {
	if (!imageEditingButton) return;
	try {
		const imageGenStatus = await isImageGenerationAvailable();
		// Image editing is available when image generation is enabled
		if (imageGenStatus.enabled) {
			imageEditingButton.style.display = "";
		} else {
			imageEditingButton.style.display = "none";
			if (isActive()) updateComposer({ imageMode: null });
		}
	} catch {
		// If not logged in or error, hide by default
		imageEditingButton.style.display = "none";
	}
}

// Update state on initialization
void updateImageEditingState();
