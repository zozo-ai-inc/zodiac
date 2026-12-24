import {
	getChatModelDefinition,
	isReasoningEffort,
	REASONING_EFFORT_LABELS,
	resolveReasoningEffort
} from "../../types/Models";
import { getSettings, onSettingsChange, updateSettings } from "../../services/Settings.service";

const reasoningEffortSetting = document.querySelector<HTMLDivElement>("#reasoning-effort-setting");
const reasoningEffortSelect = document.querySelector<HTMLSelectElement>("#reasoningEffort");

if (!reasoningEffortSetting || !reasoningEffortSelect) {
	console.error("Reasoning effort select component initialization failed");
	throw new Error("Missing DOM element: #reasoning-effort-setting or #reasoningEffort");
}

const ensuredReasoningEffortSelect = reasoningEffortSelect;

//offers only the selected model's levels and shows the preferred one moved to the nearest.
//the preference itself only changes when the user picks a level
function renderReasoningEffort(): void {
	const { model, reasoningEffort, enableThinking } = getSettings();
	const efforts = getChatModelDefinition(model)?.reasoningEfforts ?? [];
	reasoningEffortSetting!.style.display = efforts.length > 0 ? "" : "none";
	ensuredReasoningEffortSelect.replaceChildren(
		...efforts.map((effort) => new Option(REASONING_EFFORT_LABELS[effort], effort))
	);
	const selected = resolveReasoningEffort(model, reasoningEffort);
	if (selected) ensuredReasoningEffortSelect.value = selected;
	ensuredReasoningEffortSelect.disabled = !enableThinking;
}

ensuredReasoningEffortSelect.addEventListener("change", () => {
	const reasoningEffort = ensuredReasoningEffortSelect.value;
	if (isReasoningEffort(reasoningEffort)) updateSettings({ reasoningEffort });
});

onSettingsChange(["model", "chatModels", "reasoningEffort", "enableThinking"], renderReasoningEffort);
renderReasoningEffort();
