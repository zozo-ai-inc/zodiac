import { onSettingsChange, getSettings, updateSettings } from "../../services/Settings.service";
import { formatChatModelLabel, type ChatModelDefinition } from "../../types/Models";

const modelSelect = document.querySelector<HTMLSelectElement>("#selectedModel");

if (!modelSelect) {
	console.error("Model selector component initialization failed");
	throw new Error("Missing DOM element: #selectedModel");
}

const ensuredModelSelect = modelSelect;

function createModelOption(model: ChatModelDefinition, usePremiumLabel: boolean): HTMLOptionElement {
	const element = document.createElement("option");
	element.value = model.id;
	element.textContent = formatChatModelLabel(model, { usePremiumLabel });
	return element;
}

function createOptGroup(label: string, models: ChatModelDefinition[]): HTMLOptGroupElement {
	const optGroup = document.createElement("optgroup");
	optGroup.label = label;
	optGroup.append(...models.map((model) => createModelOption(model, false)));
	return optGroup;
}

function renderModelOptions(): void {
	const { chatModels, isPremiumMode } = getSettings();
	ensuredModelSelect.replaceChildren();
	ensuredModelSelect.disabled = chatModels.length === 0;

	if (chatModels.length === 0) {
		const option = document.createElement("option");
		option.value = "";
		option.textContent = "Add a Gemini or OpenRouter key to unlock models";
		option.disabled = true;
		ensuredModelSelect.append(option);
	} else if (isPremiumMode) {
		ensuredModelSelect.append(...chatModels.map((model) => createModelOption(model, true)));
	} else {
		const geminiModels = chatModels.filter((model) => model.provider === "gemini");
		const openRouterModels = chatModels.filter((model) => model.provider === "openrouter");
		if (geminiModels.length > 0) ensuredModelSelect.append(createOptGroup("Gemini", geminiModels));
		if (openRouterModels.length > 0) ensuredModelSelect.append(createOptGroup("OpenRouter", openRouterModels));
	}

	renderSelectedModel();
}

function renderSelectedModel(): void {
	ensuredModelSelect.value = getSettings().model;
}

ensuredModelSelect.addEventListener("change", () => updateSettings({ model: ensuredModelSelect.value }));

onSettingsChange(["chatModels", "isPremiumMode"], renderModelOptions);
onSettingsChange(["model"], renderSelectedModel);
renderModelOptions();
