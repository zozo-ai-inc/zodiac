import { setupDropdownMenu } from "../../utils/dropdownMenu";
import * as overlayService from "../../services/Overlay.service";

// Each sidebar tab has a + beside its search that always opens a menu of that tab's add, import and clear actions.
// The items keep their own ids, so the modules that own each action attach their handlers directly.
const triggers = document.querySelectorAll<HTMLButtonElement>("[data-sidebar-menu]");
if (triggers.length === 0) throw new Error("Missing DOM element: [data-sidebar-menu]");

const createPersonaButton = document.querySelector<HTMLButtonElement>("#btn-create-persona");
if (!createPersonaButton) throw new Error("Missing DOM element: #btn-create-persona");

createPersonaButton.addEventListener("click", () => overlayService.showAddPersonalityForm());

for (const trigger of triggers) {
	const menuId = trigger.getAttribute("aria-controls");
	const menu = menuId ? document.getElementById(menuId) : null;
	if (!menu) throw new Error(`Missing DOM element: #${menuId}`);
	setupDropdownMenu(trigger, menu);
}
