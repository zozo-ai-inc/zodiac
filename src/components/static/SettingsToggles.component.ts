import { getSettings, onSettingsChange, updateSettings } from "../../services/Settings.service";

//the switches that only turn a setting on or off, by element id and setting name alike
const TOGGLES = [
	"autoscroll",
	"streamResponses",
	"rpgGroupChatsProgressAutomatically",
	"allowPersonaPinging",
	"dynamicGroupChatPingOnly",
	"fullWidthChat"
] as const;

for (const name of TOGGLES) {
	const toggle = document.querySelector<HTMLInputElement>(`#${name}`);
	if (!toggle) {
		console.error("Settings toggles initialization failed");
		throw new Error(`Missing DOM element: #${name}`);
	}

	const render = () => {
		toggle.checked = getSettings()[name];
	};

	toggle.addEventListener("change", () => updateSettings({ [name]: toggle.checked }));
	onSettingsChange([name], render);
	render();
}
