import {
	getEffectiveDelimiterInstructions,
	getSettings,
	onSettingsChange,
	updateSettings
} from "../../services/Settings.service";
import type { DelimiterInstructions, DelimiterPreset } from "../../types/Settings";

const presetSelect = document.querySelector<HTMLSelectElement>("#delimiterPreset");
const customInstructions = document.querySelector<HTMLDivElement>("#customDelimiterInstructions");
const preview = document.querySelector<HTMLDivElement>("#delimiterPreview");
const previewDialogue = document.querySelector<HTMLParagraphElement>("#delimiterPreviewDialogue");
const previewAction = document.querySelector<HTMLParagraphElement>("#delimiterPreviewAction");
const previewThought = document.querySelector<HTMLParagraphElement>("#delimiterPreviewThought");

if (!presetSelect || !customInstructions || !preview || !previewDialogue || !previewAction || !previewThought) {
	console.error("Delimiter settings initialization failed");
	throw new Error("Missing DOM element for the response delimiter settings");
}

const CUSTOM_INSTRUCTIONS = [
	"customDialogueInstruction",
	"customActionInstruction",
	"customThoughtInstruction"
] as const;

function getPreviewFragments(instructions: DelimiterInstructions): {
	dialogue: string;
	action: string;
	thought: string;
} {
	const dialogueLower = instructions.dialogue.toLowerCase();
	const actionLower = instructions.action.toLowerCase();
	const thoughtLower = instructions.thought.toLowerCase();
	const preset = getSettings().delimiterPreset;

	let dialogue = "Hey, I missed you.";
	if (
		dialogueLower.includes("double quotes") ||
		dialogueLower.includes("between quotes") ||
		dialogueLower.includes("between double quotes")
	) {
		dialogue = '"Hey, I missed you."';
	} else if (dialogueLower.includes("single quotes") || dialogueLower.includes("apostrophe")) {
		dialogue = "'Hey, I missed you.'";
	} else if (dialogueLower.includes("curly quotes")) {
		dialogue = "“Hey, I missed you.”";
	}

	let action = "(leans against the doorframe)";
	if (actionLower.includes("asterisk") || actionLower.includes("asterisks")) {
		action = "*leans against the doorframe*";
	} else if (actionLower.includes("double bracket") || actionLower.includes("double brackets")) {
		action = "[[leans against the doorframe]]";
	} else if (actionLower.includes("bracket") || actionLower.includes("brackets")) {
		action = "[leans against the doorframe]";
	}

	let thought = "I keep my composure before I answer.";
	if (preset === "novel") {
		thought = "The character hopes this comes out right.";
	} else if (thoughtLower.includes("asterisk") || thoughtLower.includes("asterisks")) {
		thought = "*I keep my composure before I answer.*";
	} else if (thoughtLower.includes("parentheses") || thoughtLower.includes("between parentheses")) {
		thought = "(I keep my composure before I answer.)";
	} else if (thoughtLower.includes("quotes") || thoughtLower.includes("between quotes")) {
		thought = '"I keep my composure before I answer."';
	}

	return {
		dialogue,
		action,
		thought
	};
}

function renderPreset(): void {
	const { delimiterPreset } = getSettings();
	presetSelect!.value = delimiterPreset;
	customInstructions!.hidden = delimiterPreset !== "custom";
	preview!.hidden = delimiterPreset === "custom";

	const fragments = getPreviewFragments(getEffectiveDelimiterInstructions());
	previewDialogue!.textContent = `Dialogue: ${fragments.dialogue}`;
	previewAction!.textContent = `Action: ${fragments.action}`;
	previewThought!.textContent = `Thought: ${fragments.thought}`;
}

for (const name of CUSTOM_INSTRUCTIONS) {
	const input = document.querySelector<HTMLInputElement>(`#${name}`);
	if (!input) throw new Error(`Missing DOM element: #${name}`);

	const render = () => {
		const instruction = getSettings()[name];
		//saved without the outer spaces, so the space typed before the next word stays in the field
		if (input.value.trim() !== instruction) input.value = instruction;
	};

	input.addEventListener("input", () => updateSettings({ [name]: input.value.trim() }));
	onSettingsChange([name], render);
	render();
}

presetSelect.addEventListener("change", () =>
	updateSettings({ delimiterPreset: presetSelect.value as DelimiterPreset })
);

onSettingsChange(["delimiterPreset", ...CUSTOM_INSTRUCTIONS], renderPreset);
renderPreset();
