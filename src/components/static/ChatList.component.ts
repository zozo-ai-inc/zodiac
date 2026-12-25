import * as helpers from "../../utils/helpers";
import * as chatsService from "../../services/Chats.service";
import * as pinningService from "../../services/Pinning.service";
import * as toastService from "../../services/Toast.service";
import { getIsGenerating, onRepliesChange } from "../../services/Replies.service";
import { dispatchAppEvent } from "../../events";
import type { ChatSortMode, DbChat } from "../../types/Chat";
import { openDropdownPortal, type DropdownPortal } from "../../utils/dropdownPortal";

const listElement = document.querySelector<HTMLDivElement>("#chatHistorySection");
const sidebar = document.querySelector<HTMLDivElement>(".sidebar");
if (!listElement) throw new Error("Missing DOM element: #chatHistorySection");
const list = listElement;

interface ChatEntry {
	/** The chat as last shown. */
	chat: DbChat;
	radio: HTMLInputElement;
	label: HTMLLabelElement;
	title: HTMLElement;
	showPinned: (isPinned: boolean) => void;
	showGenerating: (isGenerating: boolean) => void;
}

const entries = new Map<string, ChatEntry>();
let closeOpenChatActionsMenu: (() => void) | null = null;

function getLastInteractionTimestamp(chat: DbChat): number {
	const raw = chat.lastModified as unknown;
	if (raw instanceof Date) {
		const ts = raw.getTime();
		if (!Number.isNaN(ts)) return ts;
	} else if (typeof raw === "string" || typeof raw === "number") {
		const ts = new Date(raw).getTime();
		if (!Number.isNaN(ts)) return ts;
	}

	return chat.timestamp;
}

function sortChats(chats: DbChat[], mode: ChatSortMode, pinnedIds: Set<string>): DbChat[] {
	const baseSort = (list: DbChat[]): DbChat[] => {
		const sorted = [...list];

		if (mode === "alphabetical") {
			sorted.sort((a, b) => {
				const titleA = (a.title || "").toLocaleLowerCase();
				const titleB = (b.title || "").toLocaleLowerCase();
				if (titleA < titleB) return -1;
				if (titleA > titleB) return 1;
				return 0;
			});
			return sorted;
		}

		if (mode === "created_at") {
			sorted.sort((a, b) => b.timestamp - a.timestamp);
			return sorted;
		}

		sorted.sort((a, b) => {
			const aLast = getLastInteractionTimestamp(a);
			const bLast = getLastInteractionTimestamp(b);
			return bLast - aLast;
		});
		return sorted;
	};

	const pinned: DbChat[] = [];
	const unpinned: DbChat[] = [];

	for (const chat of chats) {
		if (pinnedIds.has(chat.id)) pinned.push(chat);
		else unpinned.push(chat);
	}

	return [...baseSort(pinned), ...baseSort(unpinned)];
}

function createDivider(text: string): HTMLElement {
	const divider = document.createElement("div");
	divider.classList.add("sidebar-group-divider");
	divider.textContent = text;
	return divider;
}

const pinnedDivider = createDivider("Pinned");
const othersDivider = createDivider("All chats");

/** Returns the chat's entry as the chat is now. An existing one is kept, with its focus and open menu. */
function updateEntry(chat: DbChat): ChatEntry {
	const existing = entries.get(chat.id);
	// Only a group chat's menu has its settings.
	if (existing && !existing.chat.groupChat === !chat.groupChat) {
		// Another chat's change must not put the old name back over one that is being typed or saved.
		if (existing.chat.title !== chat.title) existing.title.textContent = chat.title;
		existing.chat = chat;
		return existing;
	}
	const entry = createEntry(chat);
	entry.title.textContent = chat.title;
	entry.showGenerating(getIsGenerating(chat.id));
	entries.set(chat.id, entry);
	return entry;
}

function renderList(): void {
	const { chats, sortMode } = chatsService.getChatsState();
	const pinnedIds = new Set(pinningService.getPinnedChatIds());
	for (const id of entries.keys()) if (!chats.has(id)) entries.delete(id);

	const elements: HTMLElement[] = [];
	const sorted = sortChats([...chats.values()], sortMode, pinnedIds);
	const pinnedCount = sorted.filter((chat) => pinnedIds.has(chat.id)).length;
	sorted.forEach((chat, index) => {
		if (pinnedCount > 0 && index === 0) elements.push(pinnedDivider);
		if (pinnedCount > 0 && index === pinnedCount) elements.push(othersDivider);
		const entry = updateEntry(chat);
		entry.showPinned(pinnedIds.has(chat.id));
		elements.push(entry.radio, entry.label);
	});

	// Moving elements takes the focus from them, so a list that is still in order is left in place.
	const isInPlace =
		elements.length === list.children.length &&
		elements.every((element, index) => element === list.children[index]);
	if (!isInPlace) list.replaceChildren(...elements);
	renderSelection();
}

function renderSelection(): void {
	const { currentChatId } = chatsService.getChatsState();
	for (const [id, { radio }] of entries) radio.checked = id === currentChatId;
}

function createEntry(chat: DbChat): ChatEntry {
	//radio button
	const chatRadioButton = document.createElement("input");
	chatRadioButton.setAttribute("type", "radio");
	chatRadioButton.setAttribute("name", "currentChat");
	chatRadioButton.setAttribute("value", "chat" + chat.id);
	chatRadioButton.id = "chat" + chat.id;
	chatRadioButton.classList.add("input-radio-currentchat");

	//label
	const chatLabel = document.createElement("label");
	chatLabel.setAttribute("for", "chat" + chat.id);
	chatLabel.classList.add("title-chat");
	chatLabel.classList.add("label-currentchat");

	// chat title
	const chatLabelText = document.createElement("span");
	chatLabelText.classList.add("chat-title-text");
	// The label also holds icons and the actions button, so the radio takes its name from the title alone.
	chatLabelText.id = `chat-title-${chat.id}`;
	chatRadioButton.setAttribute("aria-labelledby", chatLabelText.id);
	chatLabelText.style.overflow = "hidden";
	chatLabelText.style.textOverflow = "ellipsis";

	const pinnedIndicator = document.createElement("span");
	pinnedIndicator.classList.add("material-symbols-outlined", "chat-pinned-indicator");
	pinnedIndicator.textContent = "keep";
	pinnedIndicator.setAttribute("aria-hidden", "true");

	const generationIndicator = document.createElement("span");
	generationIndicator.classList.add("chat-generation-indicator", "loading-spinner");
	generationIndicator.setAttribute("aria-hidden", "true");

	// chat icon
	const chatIcon = document.createElement("span");
	chatIcon.classList.add("material-symbols-outlined");
	// Use a distinct icon for group chats
	chatIcon.classList.add("chat-icon");
	chatIcon.textContent = chat.groupChat ? "groups" : "chat_bubble";

	// actions dropdown (ellipsis + menu)
	const actionsWrapper = document.createElement("div");
	actionsWrapper.classList.add("chat-actions-wrapper");

	const actionsButton = document.createElement("button");
	actionsButton.classList.add("btn-textual", "material-symbols-outlined", "chat-actions-button");
	actionsButton.setAttribute("aria-haspopup", "true");
	actionsButton.setAttribute("aria-expanded", "false");
	actionsButton.type = "button";
	actionsButton.setAttribute("title", "Chat actions");
	actionsButton.setAttribute("aria-label", "Chat actions");
	actionsButton.textContent = "more_vert"; // material icon for vertical ellipsis

	const menu = document.createElement("div");
	menu.classList.add("chat-actions-menu");
	menu.classList.add("dropdown-menu");
	menu.setAttribute("role", "menu");
	let menuPortal: DropdownPortal | null = null;

	function resetMenuState() {
		actionsWrapper.classList.remove("open");
		actionsButton.setAttribute("aria-expanded", "false");
		menuPortal = null;
		if (closeOpenChatActionsMenu === closeMenu) closeOpenChatActionsMenu = null;
	}

	function closeMenu() {
		if (actionsWrapper.classList.contains("open") || menuPortal) {
			const portal = menuPortal;
			if (portal) {
				portal.close();
			} else {
				resetMenuState();
			}
		}
	}

	function openMenu() {
		if (!actionsWrapper.classList.contains("open")) {
			closeOpenChatActionsMenu?.();

			actionsWrapper.classList.add("open");
			actionsButton.setAttribute("aria-expanded", "true");
			menuPortal = openDropdownPortal(menu, actionsButton, { onClose: resetMenuState });
			closeOpenChatActionsMenu = closeMenu;
		}
	}

	actionsButton.addEventListener("click", (e) => {
		e.preventDefault();
		e.stopPropagation();
		if (!actionsWrapper.classList.contains("open")) {
			openMenu();
		} else {
			closeMenu();
		}
	});

	// Menu items
	const editItem = document.createElement("button");
	editItem.classList.add("chat-actions-item");
	editItem.setAttribute("role", "menuitem");
	editItem.innerHTML = `<span class="material-symbols-outlined chat-action-icon">edit</span><span>Edit title</span>`;
	const getSavedTitle = () => chatsService.getChatsState().chats.get(chat.id)?.title ?? "";
	chatLabelText.addEventListener("keydown", (e) => {
		if (chatLabelText.getAttribute("contenteditable") !== "true") return;
		if (e.key === "Enter") {
			e.preventDefault();
			chatLabelText.blur();
		} else if (e.key === "Escape") {
			e.preventDefault();
			chatLabelText.textContent = getSavedTitle();
			chatLabelText.blur();
		}
	});
	editItem.addEventListener("click", (e) => {
		e.preventDefault();
		e.stopPropagation();
		closeMenu();
		chatLabelText.setAttribute("contenteditable", "true");
		chatLabelText.focus();
		document.execCommand("selectAll", false);
		chatLabelText.addEventListener(
			"blur",
			() =>
				void (async () => {
					chatLabelText.removeAttribute("contenteditable");
					const newTitle = chatLabelText.textContent?.trim() || "";
					// A blank name is not a rename; keep the one that is saved.
					if (!newTitle || newTitle === getSavedTitle()) {
						chatLabelText.textContent = getSavedTitle();
						return;
					}
					const saved = await chatsService.editChat(chat.id, newTitle).catch((error) => {
						console.error("Failed to rename chat", error);
						return false;
					});
					if (saved) return;
					// Never show a name that was not saved.
					chatLabelText.textContent = getSavedTitle();
					toastService.danger({ title: "Rename failed", text: "Couldn't save the new chat name." });
				})(),
			{ once: true }
		);
	});

	const deleteItem = document.createElement("button");
	deleteItem.classList.add("chat-actions-item");
	deleteItem.setAttribute("role", "menuitem");
	deleteItem.innerHTML = `<span class="material-symbols-outlined chat-action-icon">delete</span><span>Delete</span>`;
	deleteItem.addEventListener(
		"click",
		(e) =>
			void (async () => {
				e.preventDefault();
				e.stopPropagation();
				closeMenu();

				const originalMarkup = deleteItem.innerHTML;
				deleteItem.disabled = true;
				deleteItem.innerHTML = `<span class="material-symbols-outlined chat-action-icon">hourglass_top</span><span>Deleting…</span>`;

				toastService.info({
					title: "Deleting chat",
					text: "Deleting chat. This can take a while for long chats."
				});

				try {
					await chatsService.deleteChat(chat.id);
					toastService.info({
						title: "Chat deleted",
						text: "Chat deleted successfully."
					});
				} catch (error) {
					console.error("Failed to delete chat", error);
					toastService.danger({
						title: "Delete failed",
						text: "Could not delete chat. Please try again."
					});
				} finally {
					deleteItem.disabled = false;
					deleteItem.innerHTML = originalMarkup;
				}
			})()
	);

	// Group settings (only for group chats)
	let groupSettingsItem: HTMLButtonElement | null = null;
	if (chat.groupChat) {
		groupSettingsItem = document.createElement("button");
		groupSettingsItem.classList.add("chat-actions-item");
		groupSettingsItem.setAttribute("role", "menuitem");
		groupSettingsItem.innerHTML = `<span class="material-symbols-outlined chat-action-icon">settings</span><span>Group Settings</span>`;
		groupSettingsItem.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			closeMenu();
			// Dispatch custom event to open group chat editor
			dispatchAppEvent("open-group-chat-editor", { chatId: chat.id });
		});
	}

	// export single chat
	const exportItem = document.createElement("button");
	exportItem.classList.add("chat-actions-item");
	exportItem.setAttribute("role", "menuitem");
	exportItem.innerHTML = `<span class="material-symbols-outlined chat-action-icon">share</span><span>Export</span>`;
	exportItem.addEventListener(
		"click",
		(e) =>
			void (async () => {
				e.preventDefault();
				e.stopPropagation();
				closeMenu();
				await chatsService.exportChat(chat.id);
			})()
	);

	const pinItem = document.createElement("button");
	pinItem.classList.add("chat-actions-item");
	pinItem.setAttribute("role", "menuitem");

	const showPinned = (isPinned: boolean) => {
		pinItem.innerHTML = isPinned
			? `<span class="material-symbols-outlined chat-action-icon">keep_off</span><span>Unpin</span>`
			: `<span class="material-symbols-outlined chat-action-icon">keep</span><span>Pin</span>`;

		pinnedIndicator.classList.toggle("hidden", !isPinned);
	};

	pinItem.addEventListener(
		"click",
		(e) =>
			void (async () => {
				e.preventDefault();
				e.stopPropagation();
				closeMenu();
				await pinningService.toggleChatPinned(chat.id);
				renderList();
			})()
	);

	if (groupSettingsItem) {
		menu.append(groupSettingsItem);
	}
	menu.append(pinItem, editItem, exportItem, deleteItem);
	actionsWrapper.append(actionsButton, menu);

	// close on outside click
	document.addEventListener("click", (e) => {
		const target = e.target as Node;
		if (!actionsWrapper.contains(target) && !menu.contains(target)) {
			closeMenu();
		}
	});

	// keyboard accessibility
	actionsButton.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			closeMenu();
			actionsButton.blur();
		} else if ((e.key === "Enter" || e.key === " ") && !actionsWrapper.classList.contains("open")) {
			e.preventDefault();
			openMenu();
		} else if (e.key === "ArrowDown") {
			e.preventDefault();
			openMenu();
			(menu.querySelector("button") as HTMLButtonElement)?.focus();
		}
	});
	menu.addEventListener("keydown", (e) => {
		const items = Array.from(menu.querySelectorAll<HTMLButtonElement>("button.chat-actions-item"));
		const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
		if (e.key === "Escape") {
			closeMenu();
			actionsButton.focus();
		} else if (e.key === "ArrowDown") {
			e.preventDefault();
			items[(currentIndex + 1) % items.length].focus();
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			items[(currentIndex - 1 + items.length) % items.length].focus();
		}
	});

	chatLabel.append(chatIcon);
	chatLabel.append(chatLabelText);
	chatLabel.append(generationIndicator);
	chatLabel.append(pinnedIndicator);
	chatLabel.append(actionsWrapper);

	chatRadioButton.addEventListener(
		"change",
		() =>
			void (async () => {
				await chatsService.loadChat(chat.id);
				if (window.innerWidth < 1032 && sidebar) {
					helpers.hideElement(sidebar);
				}
			})()
	);

	return {
		chat,
		radio: chatRadioButton,
		label: chatLabel,
		title: chatLabelText,
		showPinned,
		showGenerating(isGenerating) {
			generationIndicator.classList.toggle("hidden", !isGenerating);
			chatLabel.classList.toggle("chat-is-generating", isGenerating);
		}
	};
}

chatsService.onChatsChange(["chats", "sortMode"], renderList);
chatsService.onChatsChange(["currentChatId"], renderSelection);
onRepliesChange(["generating"], () => {
	for (const [id, entry] of entries) entry.showGenerating(getIsGenerating(id));
});
renderList();
