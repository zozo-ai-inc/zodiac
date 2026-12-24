import { getValidImageModel, IMAGE_MODELS } from "../constants/ImageModels";
import { onAppEvent } from "../events";
import { takeHeldModelPick } from "./heldModelPicks";

/** Fills a select with the image models that can do `capability`, and keeps it in step with the model catalog. */
export function bindImageModelSelect(
	select: HTMLSelectElement,
	capability: "generation" | "editing",
	storageKey: string
): void {
	const render = () =>
		select.replaceChildren(
			...IMAGE_MODELS.filter((model) => model[capability]).map((model) => new Option(model.label, model.id))
		);
	render();

	select.addEventListener("change", () => takeHeldModelPick(storageKey));
	onAppEvent("model-catalog-updated", () => {
		const selected = select.value;
		const heldPick = takeHeldModelPick(storageKey);
		render();
		select.value = getValidImageModel(heldPick ?? selected, capability);
		// Saved by the settings, like a change made by the user.
		if (heldPick || select.value !== selected) select.dispatchEvent(new Event("change", { bubbles: true }));
	});
}
