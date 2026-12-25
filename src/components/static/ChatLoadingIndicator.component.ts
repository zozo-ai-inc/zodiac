import { onChatsChange } from "../../services/Chats.service";

const indicator = document.querySelector<HTMLDivElement>("#chat-loading-indicator");
if (!indicator) throw new Error("Missing DOM element: #chat-loading-indicator");

/** Most chats open faster than this, and an indicator that only flashes is worse than none. */
const SHOW_DELAY_MS = 150;
let showTimer: number | undefined;

function setVisible(isVisible: boolean): void {
	indicator!.classList.toggle("hidden", !isVisible);
	indicator!.setAttribute("aria-hidden", String(!isVisible));
}

onChatsChange(["loadingChatId"], ({ loadingChatId }) => {
	if (loadingChatId === null) {
		window.clearTimeout(showTimer);
		showTimer = undefined;
		setVisible(false);
	} else {
		// Going from one loading chat to the next does not start the wait again.
		showTimer ??= window.setTimeout(() => setVisible(true), SHOW_DELAY_MS);
	}
});
