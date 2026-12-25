import * as messageService from "./Message.service";
import { messageElement } from "../components/dynamic/message";
import * as helpers from "../utils/helpers";
import type { Chat, ChatChange, ChatSortMode, DbChat } from "../types/Chat";
import type { ChatMessage } from "../types/ChatMessage";
import { dispatchAppEvent } from "../events";
import hljs from "highlight.js";
import { v4 as uuidv4 } from "uuid";
import { getStorage } from "./Storage.service";
import * as toastService from "./Toast.service";
import * as pinningService from "./Pinning.service";
import { openDropdownPortal, type DropdownPortal } from "../utils/dropdownPortal";
import type { LoadedPage } from "../types/LibraryStorage";
import type { TakeoutDocument } from "../types/Takeout";
import { createTakeoutDocument, describeMediaCount } from "../utils/takeout";
import { findMessageElement } from "../utils/messageElements";
import { withPosition, type NewMessage } from "../utils/messageContent";
import { byPosition, positionAfter } from "../utils/messageIds";
import { isSkipTurnMarker } from "../utils/personalityMarkers";

const messageContainer = document.querySelector<HTMLDivElement>(".message-container");
const scrollableChatContainerSelector = "#scrollable-chat-container";
const chatHistorySection = document.querySelector<HTMLDivElement>("#chatHistorySection");
const sidebar = document.querySelector<HTMLDivElement>(".sidebar");
const chatLoadingIndicator = document.querySelector<HTMLDivElement>("#chat-loading-indicator");

const PAGE_SIZE = 50; // number of messages to show per page
/** Messages that have to be downloaded are read in smaller steps, so the first ones show sooner. */
const LOAD_BATCH_SIZE = 10;

let currentChatIdState: string | null = null;
/** The first message on the page. Older ones are added when the user scrolls up. */
let oldestShownId: string | null = null;
let isLoadingOlder = false;
let scrollListenerAttached = false;
/** Details of all chats as last read or saved, so sorting the list does not read them again. */
const knownChats = new Map<string, DbChat>();
/**
 * The messages that are in memory: the latest ones of a chat, without gaps, in order. Replaced, never modified. Of the
 * open chat, and of closed ones where reading them again means a download.
 */
const loadedMessages = new Map<string, LoadedPage>();
/** Chats deleted in this tab. A reply that was still being written to one is dropped without an error. */
const deletedChatIds = new Set<string>();
const chatWriteQueueById = new Map<string, Promise<unknown>>();
let chatLoadInFlight = 0;
let chatLoadDelayTimer: number | null = null;
let activeChatLoadToken = 0;
let activeChatLoadAbortController: AbortController | null = null;
const generatingChatIds = new Set<string>();
let closeOpenChatActionsMenu: (() => void) | null = null;

const CHAT_SORT_MODE_STORAGE_KEY = "chat-sort-mode";
// Lazily initialized from localStorage on first access so that the initial
// sort on load reflects the user's last choice instead of always defaulting
// to "created_at".
let currentChatSortMode: ChatSortMode | undefined;

function loadChatSortModeFromStorage(): ChatSortMode {
	try {
		const stored = localStorage.getItem(CHAT_SORT_MODE_STORAGE_KEY);
		if (stored === "created_at" || stored === "last_interaction" || stored === "alphabetical") {
			return stored;
		}
	} catch (error) {
		console.error("Failed to load chat sort mode from storage", error);
	}
	return "created_at";
}

function setChatLoadingVisibility(isVisible: boolean) {
	if (!chatLoadingIndicator) {
		return;
	}

	chatLoadingIndicator.classList.toggle("hidden", !isVisible);
	chatLoadingIndicator.setAttribute("aria-hidden", String(!isVisible));
}

function beginChatLoadingFeedback() {
	chatLoadInFlight += 1;
	if (chatLoadInFlight !== 1) {
		return;
	}

	if (chatLoadDelayTimer !== null) {
		clearTimeout(chatLoadDelayTimer);
	}

	chatLoadDelayTimer = window.setTimeout(() => {
		chatLoadDelayTimer = null;
		if (chatLoadInFlight > 0) {
			setChatLoadingVisibility(true);
		}
	}, 150);
}

function dispatchComposerStateReset(reason: "chat-switch" | "chat-cleared", nextChatId: string | null): void {
	dispatchAppEvent("composer-state-reset", {
		reason,
		nextChatId,
		preserveMessageText: true
	});
}

function endChatLoadingFeedback() {
	chatLoadInFlight = Math.max(0, chatLoadInFlight - 1);
	if (chatLoadInFlight > 0) {
		return;
	}

	if (chatLoadDelayTimer !== null) {
		clearTimeout(chatLoadDelayTimer);
		chatLoadDelayTimer = null;
	}

	setChatLoadingVisibility(false);
}

function resetChatLoadingFeedback() {
	chatLoadInFlight = 0;

	if (chatLoadDelayTimer !== null) {
		clearTimeout(chatLoadDelayTimer);
		chatLoadDelayTimer = null;
	}

	setChatLoadingVisibility(false);
}

function updateChatGenerationIndicator(chatId: string): void {
	const label = document.querySelector<HTMLLabelElement>(`label[for='chat${chatId}']`);
	if (!label) return;

	const spinner = label.querySelector<HTMLElement>(".chat-generation-indicator");
	if (!spinner) return;

	const isGenerating = generatingChatIds.has(chatId);
	spinner.classList.toggle("hidden", !isGenerating);
	label.classList.toggle("chat-is-generating", isGenerating);
}

window.addEventListener("generation-state-changed", (event: any) => {
	const chatId = event?.detail?.chatId;
	if (!chatId) return;

	if (event.detail?.isGenerating) {
		generatingChatIds.add(chatId);
	} else {
		generatingChatIds.delete(chatId);
	}

	updateChatGenerationIndicator(chatId);
});

function beginChatLoadRequest() {
	activeChatLoadToken += 1;
	activeChatLoadAbortController?.abort();
	activeChatLoadAbortController = new AbortController();

	const token = activeChatLoadToken;
	const signal = activeChatLoadAbortController.signal;

	return {
		token,
		signal,
		isCurrent: () => activeChatLoadToken === token
	};
}

function finishChatLoadRequest(token: number) {
	if (activeChatLoadToken !== token) return;
}

function cancelActiveChatLoad() {
	activeChatLoadToken += 1;
	activeChatLoadAbortController?.abort();
	activeChatLoadAbortController = null;
}

function settleChatScrollToBottom(isCurrent: () => boolean) {
	const scrollContainer = document.querySelector<HTMLDivElement>(scrollableChatContainerSelector);
	if (!scrollContainer || !messageContainer) return;

	const snapToBottom = () => {
		if (!isCurrent()) return;
		helpers.messageContainerScrollToBottom(true);
	};

	snapToBottom();

	requestAnimationFrame(() => {
		snapToBottom();
		requestAnimationFrame(() => {
			snapToBottom();
		});
	});

	for (const delayMs of [120, 320, 650]) {
		window.setTimeout(() => {
			snapToBottom();
		}, delayMs);
	}

	const mediaElements = messageContainer.querySelectorAll<HTMLImageElement>("img");
	for (const media of mediaElements) {
		if (media.complete) continue;

		const onSettled = () => {
			snapToBottom();
		};

		media.addEventListener("load", onSettled, { once: true });
		media.addEventListener("error", onSettled, { once: true });
	}
}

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

function sortChats(chats: DbChat[], mode: ChatSortMode): DbChat[] {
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

	const pinnedIds = new Set(pinningService.getPinnedChatIds());
	const pinned: DbChat[] = [];
	const unpinned: DbChat[] = [];

	for (const chat of chats) {
		if (pinnedIds.has(chat.id)) pinned.push(chat);
		else unpinned.push(chat);
	}

	return [...baseSort(pinned), ...baseSort(unpinned)];
}

export function getCurrentChatId(): string | null {
	const currentChatElement = document.querySelector<HTMLInputElement>("input[name='currentChat']:checked");
	if (currentChatElement) {
		const rawValue = currentChatElement.value;
		if (!rawValue || rawValue === "none") {
			return null;
		}

		if (!rawValue.startsWith("chat")) {
			return null;
		}

		const chatId = rawValue.slice(4);
		return chatId || null;
	}
	return null;
}

export function isChatLoading(chatId?: string | null): boolean {
	if (!chatId) return false;
	return currentChatIdState === chatId && chatLoadInFlight > 0;
}

/** Runs tasks on a chat one after another, so each sees what the one before it saved. */
async function enqueueChatWrite<T>(chatId: string, task: () => Promise<T>): Promise<T> {
	const previous = chatWriteQueueById.get(chatId) ?? Promise.resolve();
	const run = previous.catch(() => undefined).then(task);

	const tracked = run.finally(() => {
		if (chatWriteQueueById.get(chatId) === tracked) {
			chatWriteQueueById.delete(chatId);
		}
	});

	chatWriteQueueById.set(chatId, tracked);
	return tracked;
}

async function getDetails(id: string): Promise<DbChat | undefined> {
	const known = knownChats.get(id);
	if (known) return known;
	const chat = await getStorage().getChat(id);
	if (chat) knownChats.set(id, chat);
	return chat;
}

async function saveWithinQueue(id: string, change: ChatChange): Promise<void> {
	if (deletedChatIds.has(id)) return;
	const { messages: saved, details } = await getStorage().changeChat(id, change, getLoadedMessages(id));
	knownChats.set(id, details);

	const loaded = loadedMessages.get(id);
	if (loaded) {
		const replaced = new Set([...saved.map((message) => message.id), ...(change.remove ?? [])]);
		const kept = loaded.messages.filter((message) => !replaced.has(message.id));
		loadedMessages.set(id, { ...loaded, messages: [...kept, ...saved].sort(byPosition) });
	}
	await refreshChatListAfterActivity();
}

/** Saves a change to a chat, all of it or nothing. Throws when it could not be saved. */
export async function changeChat(id: string, change: ChatChange): Promise<void> {
	await enqueueChatWrite(id, () => saveWithinQueue(id, change));
}

/**
 * Adds messages to the end of a chat, together with other changes to it, and returns them as they were added.
 * `insert` are messages that already have a place in it.
 */
export async function appendMessages(
	id: string,
	messages: NewMessage[],
	{ insert = [], ...change }: Omit<ChatChange, "add"> & { insert?: ChatMessage[] } = {}
): Promise<ChatMessage[]> {
	return await enqueueChatWrite(id, async () => {
		let last: number | undefined;
		if (!deletedChatIds.has(id)) {
			const loaded = loadedMessages.get(id);
			last = loaded ? loaded.messages.at(-1)?.position : await getStorage().getLastPosition(id);
		}
		for (const message of insert) last = Math.max(last ?? message.position, message.position);
		const add = messages.map((message) => {
			last = positionAfter(last);
			return withPosition(message, last);
		});
		await saveWithinQueue(id, { ...change, add: [...insert, ...add] });
		return add;
	});
}

/** Rebuilds the sidebar chat list. Throws, leaving the current list in place, when the chats could not be read. */
export async function initialize(): Promise<void> {
	const chatContainer = document.querySelector<HTMLDivElement>("#chatHistorySection");
	if (!chatContainer) {
		console.error("Chat container not found");
		return;
	}
	// Read before clearing, so a failed read (offline, for example) cannot empty the sidebar.
	const chats = await getStorage().listChats();
	knownChats.clear();
	for (const chat of chats) knownChats.set(chat.id, chat);

	// The open chat is whichever sidebar radio is checked, so note it before the entries are replaced.
	const currentChatId = getCurrentChatId();
	chatContainer.innerHTML = "";
	// Ensure sort mode is loaded from storage (or defaulted) before first render
	const mode = getChatSortMode();
	const sortedChats = sortChats(chats, mode);
	// For initial render, append in sorted order so the first item in the
	// sorted array appears at the top visually.
	for (const chat of sortedChats) {
		insertChatEntry(chat, "append");
	}
	await reorderChatListInDom();
	// Rebuilt entries start unchecked; keep the open chat selected without reloading it.
	if (currentChatId) {
		const currentEntry = chatContainer.querySelector<HTMLInputElement>(`input[value='chat${currentChatId}']`);
		if (currentEntry) currentEntry.checked = true;
	}
}

/** Reads the library again after it moved or was replaced, and shows the open chat as it is there now. */
export async function reload(): Promise<void> {
	await initialize();
	loadedMessages.clear();
	// Merging two libraries removes nothing, so a deleted chat can be back.
	for (const id of knownChats.keys()) deletedChatIds.delete(id);
	if (!currentChatIdState) return;
	if (knownChats.has(currentChatIdState)) await loadChat(currentChatIdState);
	else newChat();
}

export function setChatSortMode(mode: ChatSortMode) {
	currentChatSortMode = mode;
	try {
		localStorage.setItem(CHAT_SORT_MODE_STORAGE_KEY, mode);
	} catch (error) {
		console.error("Failed to persist chat sort mode", error);
	}
	// Do not fully reload the chat list here; instead, re-order existing DOM
	// entries to preserve selection and avoid flashing.
	void reorderChatListInDom();
}

export function getChatSortMode(): ChatSortMode {
	if (!currentChatSortMode) {
		currentChatSortMode = loadChatSortModeFromStorage();
	}
	return currentChatSortMode;
}

// Reorder existing DOM nodes in #chatHistorySection to match the current sort mode.
async function reorderChatListInDom() {
	if (!chatHistorySection) return;

	const sorted = sortChats([...knownChats.values()], getChatSortMode());
	const pinnedIds = new Set(pinningService.getPinnedChatIds());
	const pinnedCount = sorted.reduce((count, chat) => count + (pinnedIds.has(chat.id) ? 1 : 0), 0);
	let didInsertPinnedHeader = false;
	let didInsertOtherHeader = false;

	const fragment = document.createDocumentFragment();
	for (const chat of sorted) {
		const isPinned = pinnedIds.has(chat.id);

		if (pinnedCount > 0 && isPinned && !didInsertPinnedHeader) {
			const pinnedHeader = document.createElement("div");
			pinnedHeader.classList.add("sidebar-group-divider");
			pinnedHeader.textContent = "Pinned";
			fragment.appendChild(pinnedHeader);
			didInsertPinnedHeader = true;
		}

		if (pinnedCount > 0 && !isPinned && !didInsertOtherHeader) {
			const othersHeader = document.createElement("div");
			othersHeader.classList.add("sidebar-group-divider");
			othersHeader.textContent = "All chats";
			fragment.appendChild(othersHeader);
			didInsertOtherHeader = true;
		}

		const identifier = "chat" + chat.id;
		const radio = document.querySelector<HTMLInputElement>(`input[value='${identifier}']`);
		const label = document.querySelector<HTMLLabelElement>(`label[for='${identifier}']`);
		if (radio && label) {
			fragment.appendChild(radio);
			fragment.appendChild(label);
		}
	}

	chatHistorySection.innerHTML = "";
	chatHistorySection.appendChild(fragment);
}

// Rebuild the chat list according to the current sort mode after data changes
// (e.g., when messages are persisted and lastModified is updated).
export async function refreshChatListAfterActivity(): Promise<void> {
	try {
		const mode = getChatSortMode();

		// When activity occurs, only adjust the DOM order instead of rebuilding from DB.
		// This keeps the currently selected radio and avoids visual flashing.
		if (mode === "last_interaction" || mode === "created_at" || mode === "alphabetical") {
			await reorderChatListInDom();
		}
	} catch (error) {
		console.error("Failed to refresh chat list after activity", error);
	}
}

function insertChatEntry(chat: DbChat, position: "append" | "prepend" = "prepend") {
	let isPinned = pinningService.isChatPinned(chat.id);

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
	chatLabelText.textContent = chat.title;

	const pinnedIndicator = document.createElement("span");
	pinnedIndicator.classList.add("material-symbols-outlined", "chat-pinned-indicator");
	pinnedIndicator.textContent = "keep";
	pinnedIndicator.setAttribute("aria-hidden", "true");
	pinnedIndicator.classList.toggle("hidden", !isPinned);

	const generationIndicator = document.createElement("span");
	generationIndicator.classList.add("chat-generation-indicator", "loading-spinner");
	generationIndicator.classList.toggle("hidden", !generatingChatIds.has(chat.id));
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
	// The title as last saved; the row's `chat` snapshot goes stale after the first rename.
	let savedTitle = chat.title;
	chatLabelText.addEventListener("keydown", (e) => {
		if (chatLabelText.getAttribute("contenteditable") !== "true") return;
		if (e.key === "Enter") {
			e.preventDefault();
			chatLabelText.blur();
		} else if (e.key === "Escape") {
			e.preventDefault();
			chatLabelText.textContent = savedTitle;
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
					if (!newTitle || newTitle === savedTitle) {
						chatLabelText.textContent = savedTitle;
						return;
					}
					const saved = await editChat(chat.id, newTitle).catch((error) => {
						console.error("Failed to rename chat", error);
						return false;
					});
					if (saved) {
						savedTitle = newTitle;
						return;
					}
					// Never show a name that was not saved.
					chatLabelText.textContent = savedTitle;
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
					await deleteChat(chat.id);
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
				await exportChat(chat.id);
			})()
	);

	const pinItem = document.createElement("button");
	pinItem.classList.add("chat-actions-item");
	pinItem.setAttribute("role", "menuitem");

	const updatePinMenuUi = () => {
		pinItem.innerHTML = isPinned
			? `<span class="material-symbols-outlined chat-action-icon">keep_off</span><span>Unpin</span>`
			: `<span class="material-symbols-outlined chat-action-icon">keep</span><span>Pin</span>`;

		pinnedIndicator.classList.toggle("hidden", !isPinned);
	};

	updatePinMenuUi();

	pinItem.addEventListener(
		"click",
		(e) =>
			void (async () => {
				e.preventDefault();
				e.stopPropagation();
				closeMenu();
				isPinned = await pinningService.toggleChatPinned(chat.id);
				updatePinMenuUi();
				await reorderChatListInDom();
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
				await loadChat(chat.id);
				if (window.innerWidth < 1032 && sidebar) {
					helpers.hideElement(sidebar);
				}
			})()
	);
	if (chatHistorySection) {
		if (position === "append") {
			chatHistorySection.append(chatRadioButton, chatLabel);
		} else {
			chatHistorySection.prepend(chatRadioButton, chatLabel);
		}
	}

	updateChatGenerationIndicator(chat.id);
}

export async function addChat(title: string, content: NewMessage[] = []): Promise<string> {
	let last: number | undefined;
	const messages = content.map((message) => {
		last = positionAfter(last);
		return withPosition(message, last);
	});
	return await addChatRecord({ title, timestamp: Date.now(), content: messages });
}

export async function addChatRecord(chat: Chat & { id?: string }): Promise<string> {
	const record: DbChat = {
		id: chat.id ?? uuidv4(),
		title: chat.title,
		timestamp: chat.timestamp ?? Date.now(),
		content: chat.content,
		lastModified: chat.lastModified,
		groupChat: chat.groupChat
	};
	const storage = getStorage();
	const messages = await storage.createChat(record);
	if (storage.keepsClosedChats) loadedMessages.set(record.id, { messages, older: null });
	knownChats.set(record.id, { ...record, content: [] });
	deletedChatIds.delete(record.id);
	// New chats should appear at the top when they are created.
	insertChatEntry(record, "prepend");
	await reorderChatListInDom();
	return record.id;
}

/** The open chat, like getChatById(). */
export async function getCurrentChat(): Promise<DbChat | null> {
	const id = getCurrentChatId();
	return id ? ((await getChatById(id)) ?? null) : null;
}

export async function deleteAllChats(): Promise<void> {
	const storage = getStorage();
	for (const chat of await storage.listChats()) {
		await storage.deleteChat(chat.id);
		deletedChatIds.add(chat.id);
	}
	knownChats.clear();
	loadedMessages.clear();

	await pinningService.clearChatPins();

	// Clear chat list and messages without rebuilding from DB
	if (chatHistorySection) {
		chatHistorySection.innerHTML = "";
	}
	newChat();
}

export async function deleteChat(id: string): Promise<void> {
	await enqueueChatWrite(id, async () => {
		await getStorage().deleteChat(id);
		knownChats.delete(id);
		loadedMessages.delete(id);
		deletedChatIds.add(id);
	});

	await pinningService.removeChatPin(id);

	await removeChatFromPage(id);
}

async function removeChatFromPage(id: string): Promise<void> {
	const currentId = getCurrentChatId();

	// Remove the radio + label for this chat from the DOM
	const identifier = "chat" + id;
	const radioButton = document.querySelector<HTMLInputElement>(`input[value='${identifier}']`);
	const label = document.querySelector<HTMLLabelElement>(`label[for='${identifier}']`);
	if (radioButton) {
		radioButton.remove();
	}
	if (label) {
		label.remove();
	}

	// If the deleted chat was selected, clear the messages and selection
	if (currentId === id) {
		newChat();
	}

	await reorderChatListInDom();
}

/** Shows a chat as it is now, after something from another device took the place of what was shown. */
async function refreshChat(id: string): Promise<void> {
	const chat = await getStorage().getChat(id);
	if (!chat) {
		knownChats.delete(id);
		loadedMessages.delete(id);
		await removeChatFromPage(id);
		return;
	}
	knownChats.set(id, chat);
	const title = document.querySelector(`#chat-title-${CSS.escape(id)}`);
	if (title) title.textContent = chat.title;
	if (getCurrentChatId() === id) await loadChat(id);
	else loadedMessages.delete(id);
}

window.addEventListener("cloud-chat-changed", (event) => {
	const { chatId } = (event as CustomEvent<{ chatId: string }>).detail;
	refreshChat(chatId).catch((error) => console.error(`Failed to refresh chat ${chatId}`, error));
});

export function newChat() {
	if (!messageContainer) {
		console.error("Message container not found");
		return;
	}

	cancelActiveChatLoad();

	// Clear DOM
	messageContainer.innerHTML = "";
	document.querySelector("#chat-title")!.textContent = "";

	forgetOpenChat();
	resetChatLoadingFeedback();

	// Uncheck current chat selection
	const checkedInput = document.querySelector<HTMLInputElement>("input[name='currentChat']:checked");
	if (checkedInput) {
		checkedInput.checked = false;
	}

	dispatchComposerStateReset("chat-cleared", null);

	//dispatch event with null chat to reset UI (e.g., hide Turn Control panel)
	dispatchAppEvent("chat-loaded", { chat: null });
}

/** Lets go of a chat's messages where reading them again is quick. */
function releaseMessages(id: string): void {
	if (!getStorage().keepsClosedChats) loadedMessages.delete(id);
}

function forgetOpenChat(): void {
	if (currentChatIdState) releaseMessages(currentChatIdState);
	currentChatIdState = null;
	oldestShownId = null;
	isLoadingOlder = false;
}

/**
 * A chat with the messages that are in memory, which may be only its latest ones, or none when it is not open. Use
 * getChatWithMessages() for anything that depends on them.
 */
export async function getChatById(id: string): Promise<DbChat | undefined> {
	const chat = await getDetails(id);
	return chat && { ...chat, content: getLoadedMessages(id) };
}

/** The messages of a chat that are in memory: those of the open chat, as last saved. */
export function getLoadedMessages(id: string | null): ChatMessage[] {
	return loadedMessages.get(id ?? "")?.messages ?? [];
}

/** A chat with all of its messages, reading any that are missing. Waits for changes that are being saved. */
export async function getChatWithMessages(id: string): Promise<DbChat | undefined> {
	return await enqueueChatWrite(id, async () => {
		if (deletedChatIds.has(id)) return undefined;
		// Where that is quick, read again: another tab may have added to the chat.
		releaseMessages(id);
		const loaded = loadedMessages.get(id);
		if (!loaded || loaded.older) await loadOlderMessages(id);
		const chat = await getChatById(id);
		if (id !== currentChatIdState) releaseMessages(id);
		return chat;
	});
}

/** Reads messages before the ones that are loaded, or the latest when none are. Must run in the chat's queue. */
async function loadOlderMessages(id: string, limit?: number, signal?: AbortSignal): Promise<void> {
	const loaded = loadedMessages.get(id);
	const { messages, older } = await getStorage().loadMessages(id, {
		before: loaded?.older ?? undefined,
		limit,
		signal
	});
	loadedMessages.set(id, { messages: [...messages, ...(loaded?.messages ?? [])], older });
}

async function renderMessages(
	messages: ChatMessage[],
	prepend: boolean,
	isCurrentLoad: () => boolean = () => true
): Promise<void> {
	if (!messageContainer) {
		console.error("Message container not found while rendering messages");
		return;
	}
	if (!isCurrentLoad() || messages.length === 0) {
		return;
	}
	const scrollContainer = document.querySelector<HTMLDivElement>(scrollableChatContainerSelector);
	const previousScrollHeight = scrollContainer?.scrollHeight ?? 0;
	const previousScrollTop = scrollContainer?.scrollTop ?? 0;
	// Personas' markers have nothing to show.
	const slice = messages.filter((message) => !message.hidden || isSkipTurnMarker(message));

	const appendToRoundContainer = (target: DocumentFragment | HTMLElement, msg: ChatMessage, element: HTMLElement) => {
		const lastBlock = target.lastElementChild as HTMLElement | null;
		const currentRoundIndex = msg.roundIndex;

		if (
			typeof currentRoundIndex === "number" &&
			lastBlock?.classList.contains("round-block") &&
			lastBlock.dataset.roundIndex === String(currentRoundIndex)
		) {
			lastBlock.append(element);
			return;
		}

		if (typeof currentRoundIndex === "number") {
			const block = document.createElement("div");
			block.classList.add("round-block");
			block.dataset.roundIndex = String(currentRoundIndex);
			messageService.ensureRoundBlockUi(block as HTMLDivElement, currentRoundIndex);
			block.append(element);
			target.append(block);
			return;
		}

		target.append(element);
	};

	// For initial load (prepend = false), render slice in natural order (older -> newer)
	if (!prepend) {
		for (let i = 0; i < slice.length; i++) {
			if (!isCurrentLoad()) {
				return;
			}

			const msg = slice[i];
			const element = await messageElement(msg);

			if (!isCurrentLoad()) {
				return;
			}

			appendToRoundContainer(messageContainer, msg, element);
		}
	} else {
		// For prepending older messages:
		// 1. Render them into a DocumentFragment to minimize reflows.
		// 2. Iterate chronological (Old -> New) within the slice to build proper blocks.
		// 3. Prepend the entire fragment.
		// 4. Handle boundary merging with the existing first block.
		const fragment = document.createDocumentFragment();

		for (let i = 0; i < slice.length; i++) {
			if (!isCurrentLoad()) {
				return;
			}
			const msg = slice[i];
			const element = await messageElement(msg);

			appendToRoundContainer(fragment, msg, element);
		}

		// Boundary merging: If the last block of the fragment matches the first block of the DOM
		if (messageContainer.firstElementChild) {
			const firstBlockInDom = messageContainer.firstElementChild as HTMLElement;
			const lastBlockInFragment = fragment.lastElementChild as HTMLElement;

			if (
				firstBlockInDom?.classList.contains("round-block") &&
				lastBlockInFragment?.classList.contains("round-block") &&
				firstBlockInDom.dataset.roundIndex === lastBlockInFragment.dataset.roundIndex
			) {
				// Merge DOM block's children into fragment's last block (appending them)
				// Fragment: [Msg A]
				// DOM: [Msg B]
				// Result Fragment: [Msg A, Msg B]
				while (firstBlockInDom.firstChild) {
					lastBlockInFragment.append(firstBlockInDom.firstChild);
				}
				firstBlockInDom.remove();
			}
		}

		if (messageContainer) {
			messageContainer.prepend(fragment);
		}
	}

	if (!isCurrentLoad()) {
		return;
	}

	if (prepend && scrollContainer) {
		const newScrollHeight = scrollContainer.scrollHeight;
		scrollContainer.scrollTop = newScrollHeight - previousScrollHeight + previousScrollTop;
	} else {
		// For initial load, we want to end at the bottom
		helpers.messageContainerScrollToBottom(true);
	}

	hljs.highlightAll();
}

function attachScrollListener() {
	if (scrollListenerAttached) {
		return;
	}

	const scrollContainer = document.querySelector<HTMLDivElement>(scrollableChatContainerSelector);
	if (!scrollContainer) {
		console.error("Scrollable chat container not found when attaching scroll listener");
		return;
	}

	const onScroll = () =>
		void (async () => {
			if (isLoadingOlder || !hasOlderMessages()) {
				return;
			}
			// When the user scrolls near the top of the scrollable container, load older messages
			const threshold = 200; // px
			if (scrollContainer.scrollTop <= threshold) {
				await showOlderMessages(PAGE_SIZE);
			}
		})();

	scrollContainer.addEventListener("scroll", onScroll);
	scrollListenerAttached = true;
}

/** How many loaded messages are not on the page yet. */
function countUnshownMessages(): number {
	const messages = getLoadedMessages(currentChatIdState);
	const oldest = messages.find((message) => message.id === oldestShownId);
	if (oldest) return messages.indexOf(oldest);
	// The first message shown was deleted. Whatever is still on the page follows the ones that are not.
	const shown = messages.findIndex((message) => findMessageElement(message.id));
	return shown < 0 ? 0 : shown;
}

function hasOlderMessages(): boolean {
	return !!loadedMessages.get(currentChatIdState ?? "")?.older || countUnshownMessages() > 0;
}

/** Adds up to `count` older messages to the top of the page, reading them first where needed. */
async function showOlderMessages(count: number): Promise<void> {
	const chatId = currentChatIdState;
	if (isLoadingOlder || !chatId) return;
	isLoadingOlder = true;
	const signal = activeChatLoadAbortController?.signal;
	const loadToken = activeChatLoadToken;
	const isCurrent = () => activeChatLoadToken === loadToken;

	try {
		let remaining = count;
		while (isCurrent() && remaining > 0 && hasOlderMessages()) {
			if (countUnshownMessages() === 0) {
				const size = Math.min(LOAD_BATCH_SIZE, remaining);
				await enqueueChatWrite(chatId, async () => {
					// Something else may have loaded the whole chat meanwhile.
					if (isCurrent() && countUnshownMessages() === 0 && loadedMessages.get(chatId)?.older) {
						await loadOlderMessages(chatId, size, signal);
					}
				});
				if (!isCurrent()) return;
			}
			const end = countUnshownMessages();
			if (end === 0) continue;
			const batch = loadedMessages.get(chatId)!.messages.slice(Math.max(0, end - remaining), end);
			oldestShownId = batch[0].id;
			await renderMessages(batch, true, isCurrent);
			remaining -= batch.length;
		}
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") return;
		console.error("Failed to load older messages", error);
	} finally {
		if (isCurrent()) isLoadingOlder = false;
	}
}

export async function loadChat(chatID: string): Promise<DbChat | null | undefined> {
	const chatLoadRequest = beginChatLoadRequest();
	beginChatLoadingFeedback();
	const shouldResetComposerState = currentChatIdState !== chatID;

	try {
		if (!chatID || !messageContainer) {
			console.error("Chat ID is null or message container not found");
			throw new Error("Chat ID is null or message container not found");
		}

		forgetOpenChat();
		currentChatIdState = chatID;

		if (shouldResetComposerState) {
			dispatchComposerStateReset("chat-switch", chatID);
		}

		messageContainer.innerHTML = ""; // Clear existing messages
		// Known before its messages have arrived.
		document.querySelector("#chat-title")!.textContent = knownChats.get(chatID)?.title ?? "";

		const chat = await enqueueChatWrite(chatID, async (): Promise<DbChat | null> => {
			try {
				// Read again even when loaded before: another device or tab may have changed the chat since.
				const storage = getStorage();
				const details = await storage.getChat(chatID);
				if (!details) return null;
				knownChats.set(chatID, details);
				const latest = await storage.loadMessages(chatID, {
					limit: LOAD_BATCH_SIZE,
					signal: chatLoadRequest.signal
				});
				if (!chatLoadRequest.isCurrent()) return null;
				loadedMessages.set(chatID, latest);
			} catch (error) {
				if (!chatLoadRequest.isCurrent() || !loadedMessages.has(chatID)) throw error;
				console.error("Showing a chat as it was last loaded", error);
			}
			return (await getChatById(chatID)) ?? null;
		});
		if (!chatLoadRequest.isCurrent()) {
			return null;
		}
		if (!chat) {
			console.error("Chat not found", chatID);
			document.querySelector("#chat-title")!.textContent = "";
			return null;
		}
		document.querySelector("#chat-title")!.textContent = chat.title || "";

		const latest = chat.content.slice(-PAGE_SIZE);
		oldestShownId = latest[0]?.id ?? null;
		await renderMessages(latest, false, chatLoadRequest.isCurrent);
		if (!chatLoadRequest.isCurrent()) {
			return null;
		}
		if (latest.length > 0) settleChatScrollToBottom(chatLoadRequest.isCurrent);
		attachScrollListener();
		if (latest.length < PAGE_SIZE) void showOlderMessages(PAGE_SIZE - latest.length);

		// Dispatched for empty chats too, so the UI can update.
		dispatchAppEvent("chat-loaded", { chat });
		return chat;
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") {
			return null;
		}
		toastService.danger({
			title: "Chat Load Error",
			text: "Please report this to the developer. You might need to restart the page to continue normal usage."
		});
		console.error(error);
	} finally {
		endChatLoadingFeedback();
		finishChatLoadRequest(chatLoadRequest.token);
	}
}

/** Returns whether the new title was saved. */
export async function editChat(id: string, title: string): Promise<boolean> {
	if (!(await getChatById(id))) return false;
	await changeChat(id, { details: { title } });
	return true;
}

export async function exportChat(id: string): Promise<void> {
	let chatForExport: DbChat;
	let exportedTakeout: TakeoutDocument;
	try {
		const storage = getStorage();
		// Changes that are not in the cloud yet would otherwise be missing from a file that looks complete.
		storage.assertReadyForExport();
		const chat = await storage.getChat(id);
		if (!chat) throw new Error("Chat not found.");
		chatForExport = { ...chat, content: await storage.loadCompleteMessages(id, { media: true }) };

		// Uses the takeout format so the file embeds media bytes: media in the cloud is otherwise only a reference
		// to a blob that deleting the chat destroys. The id stays out so an import is always a new chat, which
		// never conflicts with or overwrites the original.
		const { id: _omit, ...portableChat } = chatForExport;
		exportedTakeout = await createTakeoutDocument({
			source: storage.kind,
			categories: ["chats", "media"],
			chats: [portableChat],
			personas: [],
			settings: {}
		});
	} catch (error) {
		// Lost media doesn't reach here, so this failure is retryable and worth more than a misleading file.
		console.error("Failed to export chat", error);
		toastService.danger({
			title: "Export Failed",
			text: error instanceof Error ? error.message : "Failed to read this chat's attachments and images."
		});
		return;
	}

	const blob = new Blob([JSON.stringify(exportedTakeout, null, 2)], { type: "application/json" });
	// Derive a safe filename from the chat title
	const safeTitle = (chatForExport.title || "chat")
		.toLowerCase()
		.replace(/[^a-z0-9-_]+/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_|_$/g, "")
		.slice(0, 40);
	const a = document.createElement("a");
	const url = URL.createObjectURL(blob);
	a.href = url;
	a.download = `${safeTitle || "chat"}_export.json`;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	URL.revokeObjectURL(url);

	const missingMedia = exportedTakeout.manifest.missingMedia?.[0]?.count ?? 0;
	if (missingMedia > 0) {
		toastService.warn({
			title: "Chat exported",
			text: `Exported \"${chatForExport.title || "chat"}\", but ${describeMediaCount(missingMedia)} no longer exist and could not be included.`
		});
		return;
	}

	toastService.info({
		title: "Chat exported",
		text: `Exported \"${chatForExport.title || "chat"}\".`
	});
}
