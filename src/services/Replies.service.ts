/**
 * Which chats a message is being sent in and which have a reply on its way. A module of its own because
 * Message.service.ts and the components it imports depend on each other, and both need this while they load.
 */

import type { RepliesState } from "../types/Message";
import { createStateStore } from "../utils/stateStore";

const NEW_CHAT_KEY = "__new_chat__";

const repliesStore = createStateStore<RepliesState>("replies-changed", { generating: new Map(), sending: new Set() });

/** Calls back after a reply or a send starts or ends in any chat. Returns a function that stops it. */
export const onRepliesChange = repliesStore.onChange;

export function getIsGenerating(chatId: string | null): boolean {
	return chatId !== null && repliesStore.get().generating.has(chatId);
}

export function getIsAnyGenerating(): boolean {
	return repliesStore.get().generating.size > 0;
}

export function startGeneration(chatId: string): AbortController {
	const abortController = new AbortController();
	repliesStore.set({ generating: new Map(repliesStore.get().generating).set(chatId, abortController) });
	return abortController;
}

export function endGeneration(chatId: string): void {
	if (!getIsGenerating(chatId)) return;
	const generating = new Map(repliesStore.get().generating);
	generating.delete(chatId);
	repliesStore.set({ generating });
}

/**
 * Ends a generation only if it is still the chat's current one, so a late cleanup cannot cut off a newer reply.
 * Send paths call this from `finally`, which covers handlers that throw before they reach their own endGeneration.
 */
export function endGenerationIfCurrent(chatId: string, abortController: AbortController): void {
	if (repliesStore.get().generating.get(chatId) === abortController) endGeneration(chatId);
}

export function abortGeneration(chatId: string | null): void {
	if (chatId === null) return;
	repliesStore.get().generating.get(chatId)?.abort();
	// The aborted handler may fail to save before it can end the generation, so end it here.
	endGeneration(chatId);
}

/** Whether a message is being sent in a chat, or in the chat that is about to be created for it when null. */
export function getIsSending(chatId: string | null): boolean {
	return repliesStore.get().sending.has(chatId ?? NEW_CHAT_KEY);
}

export function startSending(chatId: string | null): void {
	repliesStore.set({ sending: new Set(repliesStore.get().sending).add(chatId ?? NEW_CHAT_KEY) });
}

export function endSending(chatId: string | null): void {
	if (!getIsSending(chatId)) return;
	const sending = new Set(repliesStore.get().sending);
	sending.delete(chatId ?? NEW_CHAT_KEY);
	repliesStore.set({ sending });
}

/** The chat for a message that was sent without one exists now. */
export function moveSendingToNewChat(chatId: string): void {
	if (!getIsSending(null)) return;
	endSending(null);
	startSending(chatId);
}
