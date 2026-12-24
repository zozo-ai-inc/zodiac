import { modelRequiresThinking, modelSupportsThinking } from "../../types/Models";
import { getSettings, onSettingsChange, updateSettings } from "../../services/Settings.service";

const thinkingSelector = document.querySelector<HTMLSelectElement>("#enableThinkingSelect");
const thinkingHint = document.querySelector<HTMLDivElement>("#thinking-required-hint");
if (!thinkingSelector || !thinkingHint) {
	console.error("Thinking selector component initialization failed");
	throw new Error("Missing DOM element: #enableThinkingSelect or #thinking-required-hint");
}

const ensuredThinkingSelector = thinkingSelector;
const ensuredThinkingHint = thinkingHint;

//the model decides whether thinking is a choice at all
function getModelHint(model: string): string {
	if (!model) return "";
	if (modelRequiresThinking(model)) return "Thinking is required for the selected model.";
	if (!modelSupportsThinking(model)) return "Thinking is not available for the selected model.";
	return "";
}

function renderThinking(): void {
	const { model, enableThinking } = getSettings();
	const hint = getModelHint(model);
	ensuredThinkingSelector.value = enableThinking ? "enabled" : "disabled";
	ensuredThinkingSelector.disabled = hint !== "";
	ensuredThinkingHint.textContent = hint;
	ensuredThinkingHint.style.display = hint ? "" : "none";
}

ensuredThinkingSelector.addEventListener("change", () =>
	updateSettings({ enableThinking: ensuredThinkingSelector.value === "enabled" })
);

onSettingsChange(["model", "chatModels", "enableThinking"], renderThinking);
renderThinking();
