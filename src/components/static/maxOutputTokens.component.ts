import { getSettings, onSettingsChange, updateSettings } from "../../services/Settings.service";

const maxOutputTokensComponent = document.querySelector<HTMLInputElement>("#maxTokens");

if (!maxOutputTokensComponent) {
	console.error("Max Output Tokens component is missing.");
	throw new Error("Max Output Tokens component initialization failed.");
}

const ensuredMaxOutputTokens = maxOutputTokensComponent;
const MIN_OUTPUT_TOKENS = 100;
const MAX_OUTPUT_TOKENS = 65536;

let timer: NodeJS.Timeout;

function renderMaxOutputTokens(): void {
	const { maxTokens } = getSettings();
	//an unfinished number such as "1e" reads as empty, and writing that back would erase what is being typed
	if (ensuredMaxOutputTokens.value !== maxTokens) ensuredMaxOutputTokens.value = maxTokens;
}

ensuredMaxOutputTokens.addEventListener("input", () => {
	updateSettings({ maxTokens: ensuredMaxOutputTokens.value });
	clearTimeout(timer);
	//out-of-range values are corrected once the user stops typing
	timer = setTimeout(() => {
		const value = parseInt(ensuredMaxOutputTokens.value, 10);
		if (isNaN(value) || value < MIN_OUTPUT_TOKENS) {
			updateSettings({ maxTokens: String(MIN_OUTPUT_TOKENS) });
		} else if (value > MAX_OUTPUT_TOKENS) {
			updateSettings({ maxTokens: String(MAX_OUTPUT_TOKENS) });
		}
	}, 1000);
});

onSettingsChange(["maxTokens"], renderMaxOutputTokens);
renderMaxOutputTokens();
