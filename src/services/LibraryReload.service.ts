import { dispatchEmptyAppEvent } from "../events";
import * as chatsService from "./Chats.service";
import * as loraService from "./Lora.service";
import * as personalityService from "./Personality.service";
import * as settingsService from "./Settings.service";

/** Shows the library and settings as they are stored now, after they moved or were replaced. */
export async function reloadLibrary(): Promise<void> {
	settingsService.loadSettings();
	await loraService.initialize();
	dispatchEmptyAppEvent("lora-state-changed");
	await chatsService.reload();
	await personalityService.reloadFromDb();
}
