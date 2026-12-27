import * as messageService from "./Message.service";
import { messageElement } from "../components/dynamic/message";
import * as helpers from "../utils/helpers";
import type { Chat, ChatChange, ChatsState, ChatSortMode, DbChat } from "../types/Chat";
import type { ChatMessage } from "../types/ChatMessage";
import { dispatchAppEvent } from "../events";
import hljs from "highlight.js";
import { v4 as uuidv4 } from "uuid";
import { getStorage } from "./Storage.service";
import * as toastService from "./Toast.service";
import * as pinningService from "./Pinning.service";
import { createStateStore } from "../utils/stateStore";
import type { LoadedPage } from "../types/LibraryStorage";
import type { TakeoutDocument } from "../types/Takeout";
import { createTakeoutDocument, describeMediaCount } from "../utils/takeout";
import { findMessageElement } from "../utils/messageElements";
import { withPosition, type NewMessage } from "../utils/messageContent";
import { byPosition, positionAfter } from "../utils/messageIds";
import { isSkipTurnMarker } from "../utils/personalityMarkers";

const messageContainer = document.querySelector<HTMLDivElement>(".message-container");
const scrollableChatContainerSelector = "#scrollable-chat-container";

const PAGE_SIZE = 50; // number of messages to show per page
/** Messages that have to be downloaded are read in smaller steps, so the first ones show sooner. */
const LOAD_BATCH_SIZE = 10;

/** The first message on the page. Older ones are added when the user scrolls up. */
let oldestShownId: string | null = null;
let isLoadingOlder = false;
let scrollListenerAttached = false;
/**
 * The messages that are in memory: the latest ones of a chat, without gaps, in order. Replaced, never modified. Of the
 * open chat, and of closed ones where reading them again means a download.
 */
const loadedMessages = new Map<string, LoadedPage>();
/** Chats deleted in this tab. A reply that was still being written to one is dropped without an error. */
const deletedChatIds = new Set<string>();
const chatWriteQueueById = new Map<string, Promise<unknown>>();
let activeChatLoadToken = 0;
let activeChatLoadAbortController: AbortController | null = null;

const CHAT_SORT_MODE_STORAGE_KEY = "chat-sort-mode";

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

const chatsStore = createStateStore<ChatsState>("chats-changed", {
	chats: new Map(),
	currentChatId: null,
	loadingChatId: null,
	sortMode: loadChatSortModeFromStorage()
});

export const getChatsState = chatsStore.get;
/** Calls back after any of these changes, whatever changed it. Returns a function that stops it. */
export const onChatsChange = chatsStore.onChange;

function rememberChat(chat: DbChat): void {
	// Reading or saving it can finish after it was deleted.
	if (deletedChatIds.has(chat.id)) return;
	chatsStore.set({ chats: new Map(chatsStore.get().chats).set(chat.id, chat) });
}

function forgetChat(id: string): void {
	const chats = new Map(chatsStore.get().chats);
	chats.delete(id);
	chatsStore.set({ chats });
}

function dispatchComposerStateReset(reason: "chat-switch" | "chat-cleared", nextChatId: string | null): void {
	dispatchAppEvent("composer-state-reset", {
		reason,
		nextChatId,
		preserveMessageText: true
	});
}

function beginChatLoadRequest() {
	activeChatLoadToken += 1;
	activeChatLoadAbortController?.abort();
	activeChatLoadAbortController = new AbortController();

	const token = activeChatLoadToken;
	const signal = activeChatLoadAbortController.signal;

	return {
		signal,
		isCurrent: () => activeChatLoadToken === token
	};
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

export function getCurrentChatId(): string | null {
	return chatsStore.get().currentChatId;
}

export function isChatLoading(chatId: string): boolean {
	return chatsStore.get().loadingChatId === chatId;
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
	const known = chatsStore.get().chats.get(id);
	if (known) return known;
	const chat = await getStorage().getChat(id);
	if (chat) rememberChat(chat);
	return chat;
}

async function saveWithinQueue(id: string, change: ChatChange): Promise<void> {
	if (deletedChatIds.has(id)) return;
	const { messages: saved, details } = await getStorage().changeChat(id, change, getLoadedMessages(id));
	const loaded = loadedMessages.get(id);
	if (loaded) {
		const replaced = new Set([...saved.map((message) => message.id), ...(change.remove ?? [])]);
		const kept = loaded.messages.filter((message) => !replaced.has(message.id));
		loadedMessages.set(id, { ...loaded, messages: [...kept, ...saved].sort(byPosition) });
	}
	rememberChat(details);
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

/** Reads the list of chats. Throws, leaving the current list in place, when it could not be read. */
export async function initialize(): Promise<void> {
	const chats = await getStorage().listChats();
	chatsStore.set({ chats: new Map(chats.map((chat) => [chat.id, chat])) });
}

/** Reads the library again after it moved or was replaced, and shows the open chat as it is there now. */
export async function reload(): Promise<void> {
	await initialize();
	loadedMessages.clear();
	// Merging two libraries removes nothing, so a deleted chat can be back.
	const { chats, currentChatId } = chatsStore.get();
	for (const id of chats.keys()) deletedChatIds.delete(id);
	if (!currentChatId) return;
	if (chats.has(currentChatId)) await loadChat(currentChatId);
	else newChat();
}

export function setChatSortMode(mode: ChatSortMode) {
	chatsStore.set({ sortMode: mode });
	try {
		localStorage.setItem(CHAT_SORT_MODE_STORAGE_KEY, mode);
	} catch (error) {
		console.error("Failed to persist chat sort mode", error);
	}
}

export function getChatSortMode(): ChatSortMode {
	return chatsStore.get().sortMode;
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
	deletedChatIds.delete(record.id);
	rememberChat({ ...record, content: [] });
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
	loadedMessages.clear();
	await pinningService.clearChatPins();
	chatsStore.set({ chats: new Map() });
	newChat();
}

export async function deleteChat(id: string): Promise<void> {
	await enqueueChatWrite(id, async () => {
		await getStorage().deleteChat(id);
		loadedMessages.delete(id);
		deletedChatIds.add(id);
	});

	await pinningService.removeChatPin(id);
	forgetChat(id);
	if (getCurrentChatId() === id) newChat();
}

/** Shows a chat as it is now, after something from another device took the place of what was shown. */
async function refreshChat(id: string): Promise<void> {
	const chat = await getStorage().getChat(id);
	if (!chat) {
		loadedMessages.delete(id);
		forgetChat(id);
		if (getCurrentChatId() === id) newChat();
		return;
	}
	rememberChat(chat);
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
	chatsStore.set({ currentChatId: null, loadingChatId: null });

	dispatchComposerStateReset("chat-cleared", null);

	//dispatch event with null chat to reset UI (e.g., hide Turn Control panel)
	dispatchAppEvent("chat-loaded", { chat: null });
}

/** Lets go of a chat's messages where reading them again is quick. */
function releaseMessages(id: string): void {
	if (!getStorage().keepsClosedChats) loadedMessages.delete(id);
}

function forgetOpenChat(): void {
	const id = getCurrentChatId();
	if (id) releaseMessages(id);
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
		if (id !== getCurrentChatId()) releaseMessages(id);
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

			// One that is being sent can have been added to the page while the chat was read, and is newer then.
			appendToRoundContainer(messageContainer, msg, findMessageElement(msg.id) ?? element);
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
	const messages = getLoadedMessages(getCurrentChatId());
	const oldest = messages.find((message) => message.id === oldestShownId);
	if (oldest) return messages.indexOf(oldest);
	// The first message shown was deleted. Whatever is still on the page follows the ones that are not.
	const shown = messages.findIndex((message) => findMessageElement(message.id));
	return shown < 0 ? 0 : shown;
}

function hasOlderMessages(): boolean {
	return !!loadedMessages.get(getCurrentChatId() ?? "")?.older || countUnshownMessages() > 0;
}

/** Adds up to `count` older messages to the top of the page, reading them first where needed. */
async function showOlderMessages(count: number): Promise<void> {
	const chatId = getCurrentChatId();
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
	const shouldResetComposerState = getCurrentChatId() !== chatID;

	try {
		if (!chatID || !messageContainer) {
			console.error("Chat ID is null or message container not found");
			throw new Error("Chat ID is null or message container not found");
		}

		forgetOpenChat();
		chatsStore.set({ currentChatId: chatID, loadingChatId: chatID });

		if (shouldResetComposerState) {
			dispatchComposerStateReset("chat-switch", chatID);
		}

		messageContainer.innerHTML = ""; // Clear existing messages
		// Known before its messages have arrived.
		document.querySelector("#chat-title")!.textContent = chatsStore.get().chats.get(chatID)?.title ?? "";

		const chat = await enqueueChatWrite(chatID, async (): Promise<DbChat | null> => {
			try {
				// Read again even when loaded before: another device or tab may have changed the chat since.
				const storage = getStorage();
				const details = await storage.getChat(chatID);
				if (!details) return null;
				rememberChat(details);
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
		if (chatLoadRequest.isCurrent()) chatsStore.set({ loadingChatId: null });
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
