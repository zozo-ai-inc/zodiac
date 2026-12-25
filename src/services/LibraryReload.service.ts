import { dispatchEmptyAppEvent } from "../events";
import * as chatsService from "./Chats.service";
import * as loraService from "./Lora.service";
import * as personalityService from "./Personality.service";
import * as settingsService from "./Settings.service";

/** Shows the LoRAs in localStorage, after something other than the user's own controls changed them. */
export async function reloadLoras(): Promise<void> {
	await loraService.initialize();
	dispatchEmptyAppEvent("lora-state-changed");
}

/** Shows the library and settings as they are stored now, after they moved or were replaced. */
export async function reloadLibrary(): Promise<void> {
	settingsService.loadSettings();
	await reloadLoras();
	await chatsService.reload();
	await personalityService.reloadFromDb();
}
