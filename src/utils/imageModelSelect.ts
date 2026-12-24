import { IMAGE_MODELS } from "../constants/ImageModels";
import { onAppEvent } from "../events";
import { getSettings, onSettingsChange, updateSettings } from "../services/Settings.service";

/** Fills a select with the image models that can do `capability`, and keeps it in step with its setting and the catalog. */
export function bindImageModelSelect(
	select: HTMLSelectElement,
	capability: "generation" | "editing",
	setting: "imageModel" | "imageEditModel"
): void {
	const renderSelected = () => {
		select.value = getSettings()[setting];
	};
	const renderOptions = () => {
		select.replaceChildren(
			...IMAGE_MODELS.filter((model) => model[capability]).map((model) => new Option(model.label, model.id))
		);
		renderSelected();
	};

	select.addEventListener("change", () => updateSettings({ [setting]: select.value }));
	onSettingsChange([setting], renderSelected);
	onAppEvent("model-catalog-updated", renderOptions);
	renderOptions();
}
