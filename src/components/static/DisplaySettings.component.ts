import { getSettings, onSettingsChange, UI_SCALE_VALUES, updateSettings } from "../../services/Settings.service";

const uiScaleInput = document.querySelector<HTMLInputElement>("#uiScale");
if (!uiScaleInput) {
	console.error("Display settings initialization failed");
	throw new Error("Missing DOM element: #uiScale");
}

const ensuredUiScaleInput = uiScaleInput;

//the slider's value is the position of the scale in UI_SCALE_VALUES
function renderUiScale(): void {
	const { uiScale } = getSettings();
	document.documentElement.style.fontSize = `${uiScale}rem`;
	ensuredUiScaleInput.value = String(UI_SCALE_VALUES.indexOf(uiScale));
	//SteppedSlider highlights the active step on input. Edits are read from change, so this is not one
	ensuredUiScaleInput.dispatchEvent(new Event("input", { bubbles: true }));
}

function renderFullWidthChat(): void {
	document.body.classList.toggle("full-width-chat", getSettings().fullWidthChat);
}

ensuredUiScaleInput.addEventListener("change", () =>
	updateSettings({ uiScale: UI_SCALE_VALUES[Number(ensuredUiScaleInput.value)] })
);

onSettingsChange(["uiScale"], renderUiScale);
onSettingsChange(["fullWidthChat"], renderFullWidthChat);
renderUiScale();
renderFullWidthChat();
