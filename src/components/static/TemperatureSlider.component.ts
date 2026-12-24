import { getSettings, onSettingsChange, updateSettings } from "../../services/Settings.service";

const temperatureLabel = document.querySelector<HTMLLabelElement>("#label-temperature");
const temperatureInput = document.querySelector<HTMLInputElement>("#temperature");
if (!temperatureLabel || !temperatureInput) {
	console.error("Temperature slider elements not found");
	throw new Error("Temperature slider component is not properly initialized.");
}

const ensuredTemperatureLabel = temperatureLabel;
const ensuredTemperatureInput = temperatureInput;

function renderTemperature(): void {
	const { temperature } = getSettings();
	ensuredTemperatureInput.value = temperature;
	ensuredTemperatureLabel.textContent = (parseInt(temperature) / 100).toFixed(2);
}

ensuredTemperatureInput.addEventListener("input", () => updateSettings({ temperature: ensuredTemperatureInput.value }));

onSettingsChange(["temperature"], renderTemperature);
renderTemperature();
