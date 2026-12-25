import { isImageGenerationAvailable } from "../../services/Supabase.service";
import { getComposer, onComposerChange, updateComposer } from "../../services/Composer.service";
import { onAppEvent } from "../../events";

const imageButton = document.querySelector<HTMLButtonElement>("#btn-image");
if (!imageButton) {
	console.error("Image button component initialization failed");
	throw new Error("Missing DOM element: #btn-image");
}

const isActive = () => getComposer().imageMode === "generation";

imageButton.addEventListener("click", () => {
	updateComposer({ imageMode: isActive() ? null : "generation" });
});
onComposerChange(["imageMode"], () => imageButton.classList.toggle("btn-toggled", isActive()));

onAppEvent("composer-state-reset", () => updateComposer({ imageMode: null }));

// Listen for auth and subscription changes
onAppEvent("auth-state-changed", () => {
	void updateImageButtonState();
});
onAppEvent("subscription-updated", () => {
	void updateImageButtonState();
});

async function updateImageButtonState() {
	if (!imageButton) return;
	try {
		if ((await isImageGenerationAvailable()).enabled) {
			imageButton.style.display = "";
		} else {
			imageButton.style.display = "none";
			if (isActive()) updateComposer({ imageMode: null });
		}
	} catch {
		// If not logged in or error, show by default (probably Free tier)
		imageButton.style.display = "";
	}
}

// Update state on initialization
void updateImageButtonState();
