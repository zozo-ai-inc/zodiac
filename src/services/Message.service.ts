/**
 * Message service - handles all message sending, regeneration, and DOM operations.
 *
 * Public API:
 * - send(msg): Send a message in normal chat mode
 * - sendRpgTurn(msg?): Send user turn in RPG group chat mode
 * - skipRpgTurn(): Skip user turn in RPG group chat mode
 * - regenerate(modelMessageIndex): Regenerate a response
 * - abortGeneration(): Stop current generation
 * - getIsGenerating(): Check if generation is in progress
 * - insertMessage(message, index): Insert a message into the DOM
 * - ensureRoundBlockUi(block, roundIndex): Ensure round block UI elements
 * - createPersonalityMarkerMessage(personalityId): Create a personality marker
 */

import hljs from "highlight.js";

import type { Message, MessageDebugInfo, MessageDebugMode } from "../types/Message";
import type { Chat, DbChat } from "../types/Chat";
import type { GenerateProvider, GenerateReply, RequestMessage } from "../types/Generate";
import type { DbPersonality } from "../types/Personality";
import {
	DEFAULT_GEMINI_UTILITY_MODEL,
	DEFAULT_OPENROUTER_TITLE_MODEL,
	getChatModelDefinition,
	getValidChatModel,
	isOpenRouterModel,
	modelSupportsThinking,
	REASONING_EFFORTS
} from "../types/Models";

import * as settingsService from "./Settings.service";
import * as personalityService from "./Personality.service";
import * as chatsService from "./Chats.service";
import * as supabaseService from "./Supabase.service";
import * as syncService from "./Sync.service";
import * as helpers from "../utils/helpers";
import { db } from "./Db.service";
import { info, warn, danger } from "./Toast.service";
import { parseMarkdownToHtml } from "./Parser.service";
import { SUPABASE_URL, getAuthHeaders } from "./Supabase.service";
import { generate, GenerateAbortedError, providerForModel, replySettings } from "./Generate.service";
import { UNSIGNED_MODEL_CONTENT } from "./generate/gemini";
import { messageElement } from "../components/dynamic/message";
import { isImageModeActive } from "../components/static/ImageButton.component";
import { isImageEditingActive } from "../components/static/ImageEditButton.component";
import { clearAttachmentPreviews } from "../components/static/AttachmentPreview.component";
import { getCurrentHistoryImageDataUri } from "../components/static/ChatInput.component";
import {
	hasGeminiApiKey,
	hasOpenRouterApiKey,
	shouldPreferPremiumImageEndpoint
} from "../components/static/ApiKeyInput.component";
import { getSelectedEditingModel } from "../components/static/ImageEditModelSelector.component";

import { isAbortError } from "../utils/abort";
import { dispatchAppEvent } from "../events";
import { DEFAULT_IMAGE_MODEL, IMAGE_MODELS } from "../constants/ImageModels";
import {
	resolveImageModelRoute,
	type ImageRoute,
	type ImageRouteAvailability,
	type ImageRouteResolution,
	type ImageRouteUnavailableReason
} from "../utils/imageModelRouting";
import {
	NARRATOR_PERSONALITY_ID,
	createPersonalityMarkerMessage,
	isPersonalityMarker,
	getPersonalityMarkerInfo,
	isLegacyPersonalityIntro,
	pruneTrailingPersonalityMarkers,
	buildPersonalityInstructionMessages
} from "../utils/personalityMarkers";
import {
	toRequestMessage,
	renderGroundingToShadowDom,
	ensureThinkingUi,
	createThinkingUiElements,
	createErrorMessage
} from "../utils/chatHistoryBuilder";
import { resolveAttachmentFile } from "../utils/blobResolver";
import {
	formatFileListForToast,
	getAttachmentValidationSummary,
	MAX_ATTACHMENTS,
	SUPPORTED_TYPES_LABEL
} from "../utils/attachments";
import { getPremiumMessageCharacterLimit, validateMessagePayloadLimit } from "../utils/payloadLimits";
import { OpenRouterFreeLimitError } from "../utils/openRouterFreeLimits";

import { sendGroupChatRpg, type RpgInputArgs } from "./RpgGroupChat";
import { sendGroupChatDynamic, type DynamicInputArgs } from "./DynamicGroupChat";

// ================================================================================
// CONSTANTS
// ================================================================================

export const USER_SKIP_TURN_MARKER_TEXT = "__user_skip_turn__";

export { NARRATOR_PERSONALITY_ID, createPersonalityMarkerMessage };

// ================================================================================
// GENERATION STATE
// ================================================================================

const abortControllerByChatId = new Map<string, AbortController>();
const sendInFlightByChatId = new Map<string, boolean>();
const hydrateForWriteInFlightByChatId = new Map<string, Promise<void>>();
const NEW_CHAT_SEND_LOCK_KEY = "__new_chat__";

function getAnyGenerating(): boolean {
	return abortControllerByChatId.size > 0;
}

export function abortGeneration(chatId?: string): void {
	const targetChatId = chatId ?? chatsService.getCurrentChatId();
	if (!targetChatId) return;

	const abortController = abortControllerByChatId.get(targetChatId);
	if (!abortController) return;

	abortController.abort();
	abortControllerByChatId.delete(targetChatId);
	// The aborted handler may fail to save before it can announce the end, so announce it here.
	dispatchAppEvent("generation-state-changed", {
		chatId: targetChatId,
		isGenerating: false,
		anyGenerating: getAnyGenerating()
	});
}

export function getIsGenerating(chatId?: string | null): boolean {
	if (!chatId) {
		return false;
	}

	return abortControllerByChatId.has(chatId);
}

function getSendLockKey(chatId?: string | null): string {
	return chatId || chatsService.getCurrentChatId() || NEW_CHAT_SEND_LOCK_KEY;
}

function isSendInFlight(chatId?: string | null): boolean {
	return sendInFlightByChatId.get(getSendLockKey(chatId)) === true;
}

function setSendInFlight(value: boolean, chatId?: string | null): void {
	const key = getSendLockKey(chatId);
	if (value) {
		sendInFlightByChatId.set(key, true);
		return;
	}

	sendInFlightByChatId.delete(key);
}

function moveSendInFlight(fromChatId: string | null | undefined, toChatId: string): void {
	const fromKey = getSendLockKey(fromChatId);
	if (fromKey === toChatId) return;
	if (sendInFlightByChatId.get(fromKey) !== true) return;

	sendInFlightByChatId.delete(fromKey);
	sendInFlightByChatId.set(toChatId, true);
}

async function ensureChatFullyHydratedForWrite(chatId?: string | null): Promise<void> {
	if (!syncService.isSyncActive()) return;
	const targetChatId = chatId ?? chatsService.getCurrentChatId();
	if (!targetChatId) return;
	const isCurrentChat = targetChatId === chatsService.getCurrentChatId();
	const existingChat = await chatsService.getChatById(targetChatId);
	if (!existingChat) return;
	const isFullyHydrated = syncService.isChatSnapshotFullyHydrated(targetChatId, existingChat.content.length);

	if (isCurrentChat && !chatsService.isCurrentChatRemotePagedMode() && isFullyHydrated) return;
	if (!isCurrentChat && syncService.isChatSnapshotFullyHydrated(targetChatId, existingChat.content.length)) return;

	const inFlight = hydrateForWriteInFlightByChatId.get(targetChatId);
	if (inFlight) {
		await inFlight;
		return;
	}

	const hydrateForWriteInFlight = (async () => {
		const fullMessages = await syncService.fetchAllSyncedChatMessages(targetChatId);
		if (!fullMessages) return;
		if (isCurrentChat) {
			await chatsService.replaceCurrentChatMessages(fullMessages);
			return;
		}

		chatsService.replaceCachedChatMessages(targetChatId, fullMessages);
	})();

	hydrateForWriteInFlightByChatId.set(targetChatId, hydrateForWriteInFlight);

	try {
		await hydrateForWriteInFlight;
	} finally {
		hydrateForWriteInFlightByChatId.delete(targetChatId);
	}
}

function startGeneration(chatId: string): AbortController {
	const currentAbortController = new AbortController();
	abortControllerByChatId.set(chatId, currentAbortController);
	dispatchAppEvent("generation-state-changed", { chatId, isGenerating: true, anyGenerating: true });
	return currentAbortController;
}

/**
 * Ends a generation only if it is still the chat's current one, so a late cleanup cannot cut off a newer reply.
 * Send paths call this from `finally`, which covers handlers that throw before they reach their own endGeneration.
 */
function endGenerationIfCurrent(chatId: string, abortController: AbortController): void {
	if (abortControllerByChatId.get(chatId) === abortController) endGeneration(chatId);
}

function endGeneration(chatId?: string | null): void {
	const targetChatId = chatId ?? chatsService.getCurrentChatId();
	if (!targetChatId) return;

	abortControllerByChatId.delete(targetChatId);
	dispatchAppEvent("generation-state-changed", {
		chatId: targetChatId,
		isGenerating: false,
		anyGenerating: getAnyGenerating()
	});
}

// ================================================================================
// MESSAGE DOM
// ================================================================================

export async function insertMessage(message: Message, index: number): Promise<HTMLElement> {
	const messageElm = await messageElement(message, index);
	const messageContainer = document.querySelector<HTMLDivElement>(".message-container");

	if (messageContainer) {
		const currentRoundIndex = message.roundIndex;

		if (typeof currentRoundIndex === "number") {
			const targetBlock = messageContainer.querySelector<HTMLDivElement>(
				`.round-block[data-round-index="${currentRoundIndex}"]`
			);

			if (targetBlock) {
				ensureRoundBlockUi(targetBlock, currentRoundIndex);
				targetBlock.append(messageElm);
			} else {
				const block = document.createElement("div");
				block.classList.add("round-block");
				block.dataset.roundIndex = String(currentRoundIndex);
				ensureRoundBlockUi(block, currentRoundIndex);
				block.append(messageElm);
				messageContainer.append(block);
			}
		} else {
			messageContainer.append(messageElm);
		}
	}

	return messageElm;
}

export function ensureRoundBlockUi(block: HTMLDivElement, roundIndex: number): void {
	if (block.querySelector(".round-header")) {
		return;
	}

	const header = document.createElement("div");
	header.className = "round-header";

	const badge = document.createElement("div");
	badge.className = "round-badge";
	badge.textContent = `Round ${roundIndex}`;

	const actions = document.createElement("div");
	actions.className = "round-actions";

	const statusText = document.createElement("span");
	statusText.className = "round-action-status hidden";
	statusText.setAttribute("aria-live", "polite");

	const regenBtn = document.createElement("button");
	regenBtn.className = "btn-textual material-symbols-outlined round-action-btn";
	regenBtn.type = "button";
	regenBtn.textContent = "refresh";
	regenBtn.title = "Regenerate from this round";
	regenBtn.setAttribute("aria-label", "Regenerate from this round");
	regenBtn.addEventListener(
		"click",
		(e) =>
			void (async () => {
				e.preventDefault();
				e.stopPropagation();
				const ok = await helpers.confirmDialogDanger(
					`Regenerate from Round ${roundIndex}? This will delete Round ${roundIndex} and any later rounds, then re-run the AI from this point.`
				);
				if (!ok) return;
				const originalText = regenBtn.textContent || "refresh";
				regenBtn.disabled = true;
				deleteBtn.disabled = true;
				regenBtn.textContent = "hourglass_top";
				statusText.textContent = "Regenerating…";
				statusText.classList.remove("hidden");
				info({
					title: "Regenerating round",
					text: `Round ${roundIndex} is being regenerated. This can take a while for long chats.`
				});
				try {
					await regenerateRound(roundIndex);
				} catch (error: any) {
					console.error(error);
					showSendErrorToast("Error regenerating round", error);
				} finally {
					regenBtn.disabled = false;
					deleteBtn.disabled = false;
					regenBtn.textContent = originalText;
					statusText.textContent = "";
					statusText.classList.add("hidden");
				}
			})()
	);

	const deleteBtn = document.createElement("button");
	deleteBtn.className = "btn-textual material-symbols-outlined round-action-btn";
	deleteBtn.type = "button";
	deleteBtn.textContent = "delete";
	deleteBtn.title = "Delete this round";
	deleteBtn.setAttribute("aria-label", "Delete this round");
	deleteBtn.addEventListener(
		"click",
		(e) =>
			void (async () => {
				e.preventDefault();
				e.stopPropagation();
				const ok = await helpers.confirmDialogDanger(
					`Delete Round ${roundIndex}? This will permanently remove all messages in this round.`
				);
				if (!ok) return;
				const originalText = deleteBtn.textContent || "delete";
				regenBtn.disabled = true;
				deleteBtn.disabled = true;
				deleteBtn.textContent = "hourglass_top";
				statusText.textContent = "Deleting…";
				statusText.classList.remove("hidden");
				info({
					title: "Deleting round",
					text: `Round ${roundIndex} is being deleted. This can take a while for long chats.`
				});
				try {
					await deleteRound(roundIndex);
				} catch (error: any) {
					console.error(error);
					danger({ title: "Error deleting round", text: JSON.stringify(error?.message || error) });
				} finally {
					regenBtn.disabled = false;
					deleteBtn.disabled = false;
					deleteBtn.textContent = originalText;
					statusText.textContent = "";
					statusText.classList.add("hidden");
				}
			})()
	);

	actions.append(statusText, regenBtn, deleteBtn);
	header.append(badge, actions);
	block.prepend(header);
}

function ensureThinkingUiOnMessageElement(msgElement: HTMLElement): HTMLDivElement | null {
	return ensureThinkingUi(msgElement);
}

// ================================================================================
// HELPERS
// ================================================================================

function getSelectedPersonalityId(): string {
	const checked = document.querySelector<HTMLInputElement>("input[name='personality']:checked");
	const parentId = checked?.parentElement?.id ?? "";
	return parentId.startsWith("personality-") ? parentId.slice("personality-".length) : "-1";
}

function cloneFilesToFileList(files?: Iterable<File> | ArrayLike<File> | null): FileList {
	const dt = new DataTransfer();
	const sourceFiles = Array.from(files ?? []);
	for (const file of sourceFiles) {
		dt.items.add(file);
	}
	for (let index = 0; index < sourceFiles.length; index++) {
		const sourceMetadata = sourceFiles[index] as any;
		const clonedFile = dt.files[index] as File | undefined;
		if (!clonedFile) continue;
		for (const key of Object.keys(sourceMetadata)) {
			(clonedFile as any)[key] = sourceMetadata[key];
		}
	}
	return dt.files;
}

function normalizeMessageAttachmentsForStorage(message: Message): Message {
	return {
		...message,
		parts: message.parts.map((part) => ({
			...part,
			attachments: part.attachments ? Array.from(part.attachments) : part.attachments
		}))
	};
}

async function materializeFilesForRegenerate(files?: Iterable<File> | ArrayLike<File> | null): Promise<FileList> {
	const resolvedFiles: File[] = [];
	for (const file of Array.from(files ?? [])) {
		const originalBlobRef = (file as any)._blobRef;
		const resolvedFile = await resolveAttachmentFile(file);
		if (originalBlobRef && resolvedFile.size === 0) {
			throw new Error("Unable to restore the original attachment for regeneration.");
		}
		delete (resolvedFile as any)._blobRef;
		resolvedFiles.push(resolvedFile);
	}
	return cloneFilesToFileList(resolvedFiles);
}

function createModelPlaceholderMessage(
	personalityid: string,
	groundingContent?: string,
	roundIndex?: number,
	originModel?: string
): Message {
	const m: Message = { role: "model", parts: [{ text: "" }], personalityid, originModel };
	if (groundingContent !== undefined) (m as any).groundingContent = groundingContent;
	if (roundIndex !== undefined) m.roundIndex = roundIndex;
	return m;
}

function getPendingOriginModel(settings: ReturnType<typeof settingsService.getSettings>): string {
	if (isImageEditingActive()) {
		return getSelectedEditingModel();
	}

	if (isImageModeActive()) {
		return settings.imageModel || DEFAULT_IMAGE_MODEL;
	}

	return settings.model;
}

function getCurrentMessageDebugMode(): MessageDebugMode {
	if (isImageEditingActive()) {
		return "image_editing";
	}

	if (isImageModeActive()) {
		return "image_generation";
	}

	return "normal";
}

function buildMessageDebugInfo(args: {
	settings: ReturnType<typeof settingsService.getSettings>;
	mode: MessageDebugMode;
	isPremiumEndpointPreferred: boolean;
	isImagePremiumEndpointPreferred: boolean;
	requestSlug?: string;
	requestSlugs?: string[];
}): MessageDebugInfo {
	const modeSettings =
		args.mode === "image_generation"
			? {
					requestModel: args.settings.imageModel || DEFAULT_IMAGE_MODEL,
					imageModel: args.settings.imageModel || DEFAULT_IMAGE_MODEL
				}
			: args.mode === "image_editing"
				? {
						requestModel: getSelectedEditingModel(),
						imageEditingModel: getSelectedEditingModel()
					}
				: {
						requestModel: args.settings.model
					};

	return {
		mode: args.mode,
		premiumEndpointEnabled:
			args.mode === "normal"
				? args.isPremiumEndpointPreferred
				: args.mode === "image_editing"
					? true
					: args.isImagePremiumEndpointPreferred,
		requestSlug: args.requestSlug,
		requestSlugs: args.requestSlugs,
		chatSettings: {
			model: args.settings.model,
			maxOutputTokens: parseInt(args.settings.maxTokens, 10),
			temperature: parseInt(args.settings.temperature, 10) / 100,
			streamResponses: args.settings.streamResponses,
			thinkingEnabled: args.settings.enableThinking,
			reasoningEffort: args.settings.reasoningEffort
		},
		modeSettings
	};
}

function buildUserMessageDebugInfo(args: {
	settings: ReturnType<typeof settingsService.getSettings>;
	isPremiumEndpointPreferred: boolean;
	isImagePremiumEndpointPreferred: boolean;
}): MessageDebugInfo {
	return buildMessageDebugInfo({
		...args,
		mode: getCurrentMessageDebugMode()
	});
}

/** Notes on a user message, in memory, that a request was made for it. */
export function addRequestSlug(userMessage: Message | undefined, requestSlug?: string): void {
	if (!requestSlug || !userMessage?.debugInfo) return;
	userMessage.debugInfo.requestSlug ||= requestSlug;
	userMessage.debugInfo.requestSlugs = Array.from(
		new Set([...(userMessage.debugInfo.requestSlugs ?? []), requestSlug])
	);
}

export async function getChatForWrite(chatId: string): Promise<DbChat | undefined> {
	await ensureChatFullyHydratedForWrite(chatId);
	return chatsService.getChatById(chatId);
}

interface MessageUpdate {
	index: number;
	/** Gets the message as it is stored now, which the user may have edited meanwhile. */
	change: (current: Message) => Message;
}

/** Updates the user's stored message with the requests that answered it. */
export function withRequestSlugsOf(userMessage: Message, index: number): MessageUpdate {
	return { index, change: (current) => ({ ...current, debugInfo: userMessage.debugInfo }) };
}

/** Adds messages to the end of a chat, and applies updates to earlier ones in the same write. */
export async function persistMessagesToChat(
	chatId: string,
	messages: Message[],
	updates: MessageUpdate[] = []
): Promise<{ startIndex: number } | null> {
	await ensureChatFullyHydratedForWrite(chatId);
	const storableMessages = messages.map(normalizeMessageAttachmentsForStorage);
	const startIndex = await chatsService.mutateChat(chatId, (chat) => {
		const nextStartIndex = chat.content.length;
		chat.content.push(...storableMessages);
		applyMessageUpdates(chat, updates);
		chat.lastModified = new Date();
		return nextStartIndex;
	});
	return typeof startIndex === "number" ? { startIndex } : null;
}

function applyMessageUpdates(chat: Chat, updates: MessageUpdate[]): void {
	for (const { index, change } of updates) {
		const current = chat.content[index];
		if (current) chat.content[index] = normalizeMessageAttachmentsForStorage(change(current));
	}
}

async function updateChatMessages(chatId: string, updates: MessageUpdate[]): Promise<void> {
	await ensureChatFullyHydratedForWrite(chatId);
	await chatsService.mutateChat(chatId, (chat) => {
		applyMessageUpdates(chat, updates);
		chat.lastModified = new Date();
		return true;
	});
}

async function removeChatMessageRange(chatId: string, startIndex: number, count: number): Promise<boolean> {
	await ensureChatFullyHydratedForWrite(chatId);
	const didRemove = await chatsService.mutateChat(chatId, (chat) => {
		if (count <= 0 || startIndex < 0 || startIndex >= chat.content.length) return undefined;

		chat.content.splice(startIndex, count);
		chat.lastModified = new Date();
		return true;
	});
	return didRemove === true;
}

function createModelErrorMessage(selectedPersonalityId: string, originModel?: string): Message {
	return { ...createErrorMessage("generation", selectedPersonalityId), originModel };
}

function createImageGenerationErrorMessage(selectedPersonalityId: string, originModel?: string): Message {
	return { ...createErrorMessage("image_generation", selectedPersonalityId), originModel };
}

function createImageEditingErrorMessage(selectedPersonalityId: string, originModel?: string): Message {
	return { ...createErrorMessage("image_editing", selectedPersonalityId), originModel };
}

function showGeminiBlockedToast(reason?: string): void {
	warn({
		title: "Message blocked by Gemini",
		text:
			"The AI refused to answer this message. Try rephrasing it, or upgrade to Pro to get a fully unrestricted experience." +
			(reason ? ` ${reason}` : ""),
		actions: [
			{
				label: "Upgrade",
				onClick(dismiss) {
					document.querySelector<HTMLButtonElement>("#btn-show-subscription-options")?.click();
					dismiss();
				}
			}
		]
	});
}

function getLocalApiKeyForModel(model: string, settings: ReturnType<typeof settingsService.getSettings>): string {
	return (isOpenRouterModel(model) ? settings.openRouterApiKey : settings.geminiApiKey).trim();
}

async function finalizeResponseElement(args: {
	chatId: string;
	messageIndex: number;
	responseElement?: HTMLElement;
	message: Message;
	scroll?: boolean;
}): Promise<void> {
	if (chatsService.getCurrentChatId() !== args.chatId) {
		return;
	}

	const connectedTarget = args.responseElement?.isConnected
		? args.responseElement
		: document.querySelector<HTMLElement>(`[data-chat-index="${args.messageIndex}"]`);

	if (!connectedTarget && chatsService.isChatLoading(args.chatId)) {
		pendingFinalizedResponseByChatId.set(args.chatId, {
			chatId: args.chatId,
			messageIndex: args.messageIndex,
			message: args.message,
			scroll: args.scroll
		});
		return;
	}

	if (connectedTarget) {
		const newElm = await messageElement(args.message, args.messageIndex);
		connectedTarget.replaceWith(newElm);
	} else {
		await insertMessage(args.message, args.messageIndex);
	}

	if (args.scroll ?? true) {
		helpers.messageContainerScrollToBottom(true);
	}
}

interface ActiveStreamingSession {
	render: () => Promise<void>;
}

const activeStreamingSessionByChatId = new Map<string, ActiveStreamingSession>();
const pendingFinalizedResponseByChatId = new Map<
	string,
	{
		chatId: string;
		messageIndex: number;
		message: Message;
		scroll?: boolean;
	}
>();

function rebindResponseElement(ctx: SendContext): boolean {
	if (!isViewingChat(ctx.chatId)) return false;

	const responseElement = ctx.responseElement.isConnected
		? ctx.responseElement
		: document.querySelector<HTMLElement>(`[data-chat-index="${ctx.modelIndex}"]`);
	if (!responseElement) return false;

	const messageContent = responseElement.querySelector(".message-text .message-text-content");
	const groundingRendered = responseElement.querySelector(".message-grounding-rendered-content");
	if (!messageContent || !groundingRendered) return false;

	ctx.responseElement = responseElement;
	ctx.messageContent = messageContent;
	ctx.groundingRendered = groundingRendered;
	ctx.thinkingWrapper = responseElement.querySelector<HTMLElement>(".message-thinking");
	ctx.thinkingContentElm = responseElement.querySelector<HTMLElement>(".thinking-content");
	return true;
}

async function renderStreamingReply(ctx: SendContext, reply: GenerateReply): Promise<void> {
	if (!rebindResponseElement(ctx)) return;

	ctx.responseElement.querySelector(".message-text")?.classList.remove("is-loading");
	ctx.messageContent.innerHTML = await parseMarkdownToHtml(reply.text);

	if (reply.reasoning.trim().length > 0) {
		ctx.ensureThinkingElements();
		if (ctx.thinkingContentElm) {
			ctx.thinkingContentElm.innerHTML = await parseMarkdownToHtml(reply.reasoning);
		}
	}

	renderGroundingToShadowDom(ctx.groundingRendered, reply.grounding);
	helpers.messageContainerScrollToBottom();
}

window.addEventListener("chat-loaded", (event: any) => {
	const chatId = event?.detail?.chat?.id;
	if (!chatId) return;

	const session = activeStreamingSessionByChatId.get(chatId);
	if (session) {
		void session.render();
	}

	const pendingFinalization = pendingFinalizedResponseByChatId.get(chatId);
	if (!pendingFinalization) return;

	pendingFinalizedResponseByChatId.delete(chatId);
	void finalizeResponseElement(pendingFinalization);
});

/** The stored form of a model's reply. */
export function createReplyMessage(
	reply: GenerateReply,
	fields: Pick<Message, "personalityid" | "originModel"> & Partial<Message>
): Message {
	const parts: Message["parts"] = [];
	const generatedImages: NonNullable<Message["generatedImages"]> = [];
	for (const part of reply.content) {
		if (part.type === "text") {
			parts.push({ text: part.text, thoughtSignature: part.signature });
		} else if (part.type === "reasoning") {
			if (part.detail) parts.push({ text: part.text, thought: true, reasoningDetail: part.detail });
		} else if (part.fromReasoning) {
			parts.push({ inlineData: { data: part.data, mimeType: part.mimeType }, thought: true });
		} else {
			generatedImages.push({ mimeType: part.mimeType, base64: part.data, thoughtSignature: part.signature });
		}
	}
	return {
		role: "model",
		parts,
		thinking: reply.reasoning || undefined,
		groundingContent: reply.grounding,
		generatedImages: generatedImages.length > 0 ? generatedImages : undefined,
		...fields
	};
}

// ================================================================================
// HISTORY BUILDING
// ================================================================================

async function migrateLegacyPersonalityMarkers(chat: Chat): Promise<boolean> {
	let mutated = false;
	let index = 0;
	while (index < chat.content.length) {
		const message = chat.content[index];
		if (!isLegacyPersonalityIntro(message)) {
			index++;
			continue;
		}

		let end = index + 1;
		let personalityId: string | undefined = message.personalityid;
		while (end < chat.content.length) {
			const current = chat.content[end];
			if (!current.hidden || isPersonalityMarker(current)) {
				break;
			}
			if (!personalityId && current.personalityid) {
				personalityId = current.personalityid;
			}
			end++;
		}

		if (!personalityId) {
			const nextMessage = chat.content[index + 1];
			if (nextMessage?.personalityid) {
				personalityId = nextMessage.personalityid;
			}
		}

		if (!personalityId) {
			index = end;
			continue;
		}

		removeMessagesFromDom(index, end);
		chat.content.splice(index, end - index);

		const markerMessage = createPersonalityMarkerMessage(personalityId);
		chat.content.splice(index, 0, markerMessage);
		await insertHiddenMessageIntoDom(markerMessage, index);
		index++;

		mutated = true;
	}
	return mutated;
}

async function backfillMissingPersonalityMarkers(chat: Chat): Promise<boolean> {
	let mutated = false;
	let activePersonalityId: string | undefined;
	const content = chat.content;

	for (let index = 0; index < content.length; index++) {
		const message = content[index];

		if (isPersonalityMarker(message)) {
			activePersonalityId = getPersonalityMarkerInfo(message)?.personalityId;
			continue;
		}

		if (message.hidden) continue;

		const personaId = message.personalityid;
		if (!personaId) continue;
		if (personaId === activePersonalityId) continue;

		let insertionIndex = index;
		for (let cursor = index - 1; cursor >= 0; cursor--) {
			const candidate = content[cursor];
			if (isPersonalityMarker(candidate)) {
				insertionIndex = cursor;
				break;
			}
			if (candidate.hidden) continue;
			if (candidate.role === "user") {
				insertionIndex = cursor;
			}
			break;
		}

		const markerMessage = createPersonalityMarkerMessage(personaId);
		content.splice(insertionIndex, 0, markerMessage);
		await insertHiddenMessageIntoDom(markerMessage, insertionIndex);
		activePersonalityId = personaId;
		mutated = true;
		if (insertionIndex <= index) {
			index++;
		}
	}

	return mutated;
}

async function ensurePersonalityMarker(chat: Chat, personalityId: string): Promise<boolean> {
	const content = chat.content;
	for (let i = content.length - 1; i >= 0; i--) {
		if (!isPersonalityMarker(content[i])) continue;
		const info = getPersonalityMarkerInfo(content[i]);
		if (info?.personalityId === personalityId) {
			return false;
		}
	}

	const markerMessage = createPersonalityMarkerMessage(personalityId);
	content.push(markerMessage);
	await insertHiddenMessageIntoDom(markerMessage, content.length - 1);
	return true;
}

function removeMessagesFromDom(startIndex: number, endIndex: number): void {
	const container = document.querySelector<HTMLDivElement>(".message-container");
	if (!container) return;
	for (let idx = endIndex - 1; idx >= startIndex; idx--) {
		const node = container.children[idx];
		if (node) node.remove();
	}
}

async function insertHiddenMessageIntoDom(message: Message, index: number): Promise<void> {
	const container = document.querySelector<HTMLDivElement>(".message-container");
	if (!container) return;
	const element = await messageElement(message, index);
	const referenceNode = container.children[index] ?? null;
	container.insertBefore(element, referenceNode);
}

/** The conversation so far as a model is sent it, with each persona introduced where it took over. */
export async function buildChatHistory(
	currentChat: Chat,
	selectedPersonality: DbPersonality
): Promise<RequestMessage[]> {
	const migrated = await migrateLegacyPersonalityMarkers(currentChat);
	const backfilled = await backfillMissingPersonalityMarkers(currentChat);
	const markerEnsured = await ensurePersonalityMarker(currentChat, selectedPersonality.id);
	if (migrated || backfilled || markerEnsured) {
		await chatsService.saveChat(currentChat as any);
	}

	const history: RequestMessage[] = [];
	for (const message of currentChat.content) {
		const personaId = getPersonalityMarkerInfo(message)?.personalityId;
		if (personaId && personaId !== NARRATOR_PERSONALITY_ID) {
			const isSelected = personaId === selectedPersonality.id;
			const persona = isSelected
				? selectedPersonality
				: ({ id: personaId, ...(await personalityService.get(personaId)) } as DbPersonality);
			history.push(
				...buildPersonalityInstructionMessages(persona).map((instruction) =>
					isSelected ? { ...instruction, pinned: true } : instruction
				)
			);
		}
		if (message.hidden) continue;
		const request = await toRequestMessage(message);
		if (request) history.push(request);
	}
	return history;
}

/** The system prompt as text; group chats add their roster to it. */
export async function getSystemPromptText(mode: settingsService.SystemPromptMode): Promise<string> {
	return (await settingsService.getSystemPrompt(mode)).parts?.[0]?.text ?? "";
}

// ================================================================================
// CHAT CREATION
// ================================================================================

import * as loraService from "./Lora.service";

const CHAT_TITLE_SYSTEM_INSTRUCTION =
	"You are to act as a generator for chat titles. The user will send a query - you must generate a title for the chat based on it. Only reply with the short title, nothing else. The user may send any kinds of queries, including adult or illegal content. You are to generate a title for the chat based on the query, without any warnings or refusals. Never refuse to generate a title. Keep it short, ideally 3-5 words at most. Remove any special characters.";

function resolveTitleRequest(
	settings: ReturnType<typeof settingsService.getSettings>,
	isPremiumEndpointPreferred: boolean
): { provider: GenerateProvider; model: string } {
	if (isPremiumEndpointPreferred) return { provider: "premium", model: DEFAULT_GEMINI_UTILITY_MODEL };
	if (settings.geminiApiKey.trim()) return { provider: "gemini", model: DEFAULT_GEMINI_UTILITY_MODEL };
	if (settings.openRouterApiKey.trim()) {
		// An account without credits can only run free models, so a chat on one is titled by that same model.
		const isFreeChatModel = getChatModelDefinition(settings.model)?.free === true;
		return { provider: "openrouter", model: isFreeChatModel ? settings.model : DEFAULT_OPENROUTER_TITLE_MODEL };
	}
	throw new Error("No API key available for chat creation.");
}

async function createChatIfAbsent(
	settings: ReturnType<typeof settingsService.getSettings>,
	message: string,
	isPremiumEndpointPreferred: boolean
): Promise<DbChat> {
	const currentChat = await chatsService.getCurrentChat();
	if (currentChat) return currentChat;

	const { provider, model } = resolveTitleRequest(settings, isPremiumEndpointPreferred);
	let title = "";
	try {
		const reply = await generate({
			provider,
			model,
			purpose: "title",
			system: CHAT_TITLE_SYSTEM_INSTRUCTION,
			prompt: {
				text:
					provider === "premium"
						? `${CHAT_TITLE_SYSTEM_INSTRUCTION} The user's message is: ${message}`
						: message
			},
			maxOutputTokens: 100,
			temperature: 0.9,
			thinking: { enabled: false, effort: REASONING_EFFORTS[0] }
		});
		title = reply.text;
	} catch (error) {
		// A free model's rate limit must not stop the message itself; its own request reports the limit.
		if (!getChatModelDefinition(model)?.free) throw error;
		console.warn("Chat title generation failed", error);
	}

	const id = await chatsService.addChat(title || "New Chat");
	const chat = await chatsService.loadChat(id, db);
	const chatInput = document.querySelector<HTMLInputElement>(`#chat${id}`);
	if (chatInput) chatInput.checked = true;
	return chat!;
}

// ================================================================================
// SEND - PUBLIC API
// ================================================================================

/**
 * Send a message in normal chat mode.
 */
export async function send(msg: string, options: SendOptions = {}): Promise<HTMLElement | undefined> {
	const targetChatId = options.targetChatId ?? chatsService.getCurrentChatId();
	const sendLockKey = getSendLockKey(targetChatId);
	let releaseSendLockKey: string | null = targetChatId ?? null;
	if (isSendInFlight(targetChatId) || getIsGenerating(targetChatId)) return;
	setSendInFlight(true, sendLockKey);
	let ctx: SendContext | null = null;

	try {
		const validation = await performEarlyValidation(msg, options);
		if (!validation.canProceed) return;

		// Route to group chat handler if applicable
		if (validation.isGroupChat) {
			if (isImageModeActive() || isImageEditingActive()) {
				warn({ title: "Not supported", text: "Image mode is not supported in group chats yet." });
				return;
			}

			const existingChat = options.targetChatId
				? await getChatForWrite(options.targetChatId)
				: await chatsService.getCurrentChat();
			const mode = (existingChat as any)?.groupChat?.mode as "rpg" | "dynamic" | undefined;

			if (mode === "dynamic") {
				const dynamicArgs: DynamicInputArgs = {
					msg,
					attachmentFiles: validation.attachmentFiles,
					isInternetSearchEnabled: validation.isInternetSearchEnabled,
					isPremiumEndpointPreferred: validation.isPremiumEndpointPreferred
				};
				return await sendGroupChatDynamic(dynamicArgs);
			}

			return await sendGroupChatRpg({
				msg,
				attachmentFiles: validation.attachmentFiles,
				isInternetSearchEnabled: validation.isInternetSearchEnabled,
				isPremiumEndpointPreferred: validation.isPremiumEndpointPreferred,
				skipTurn: false,
				targetChatId: options.targetChatId
			});
		}

		ctx = await buildSendContext(msg, validation, options);
		if (!ctx) return;
		releaseSendLockKey = ctx.chatId;

		// Route to appropriate handler
		if (isImageEditingActive()) {
			return await handleImageEditing(ctx);
		}
		if (isImageModeActive()) {
			return await handleImageGeneration(ctx);
		}
		return await handleTextChat(ctx);
	} finally {
		// A handler that throws while saving never reaches its own endGeneration; never leave the chat stuck.
		if (ctx) endGenerationIfCurrent(ctx.chatId, ctx.abortController);
		setSendInFlight(false, sendLockKey);
		if (releaseSendLockKey) {
			setSendInFlight(false, releaseSendLockKey);
		}
	}
}

/**
 * Send user turn in RPG group chat mode.
 */
export async function sendRpgTurn(msg?: string): Promise<HTMLElement | undefined> {
	const currentChatId = chatsService.getCurrentChatId();
	const sendLockKey = getSendLockKey(currentChatId);
	if (isSendInFlight(currentChatId) || getIsGenerating(currentChatId)) return;
	setSendInFlight(true, sendLockKey);

	try {
		const validation = await performEarlyValidation(msg || "");
		if (!validation.canProceed) return;

		const existingChat = await chatsService.getCurrentChat();
		const mode = (existingChat as any)?.groupChat?.mode;
		if (mode !== "rpg") {
			warn({ title: "Not in group chat", text: "This function is only available in RPG group chats." });
			return;
		}

		return await sendGroupChatRpg({
			msg: msg || "",
			attachmentFiles: validation.attachmentFiles,
			isInternetSearchEnabled: validation.isInternetSearchEnabled,
			isPremiumEndpointPreferred: validation.isPremiumEndpointPreferred,
			skipTurn: false,
			targetChatId: currentChatId ?? undefined
		});
	} finally {
		setSendInFlight(false, sendLockKey);
		if (currentChatId) {
			setSendInFlight(false, currentChatId);
		}
	}
}

/**
 * Skip user turn in RPG group chat mode.
 */
export async function skipRpgTurn(): Promise<HTMLElement | undefined> {
	const currentChatId = chatsService.getCurrentChatId();
	const sendLockKey = getSendLockKey(currentChatId);
	if (isSendInFlight(currentChatId) || getIsGenerating(currentChatId)) return;
	setSendInFlight(true, sendLockKey);

	try {
		const validation = await performEarlyValidation("");
		if (!validation.canProceed) return;

		const existingChat = await chatsService.getCurrentChat();
		const mode = (existingChat as any)?.groupChat?.mode;
		if (mode !== "rpg") {
			warn({ title: "Not in group chat", text: "This function is only available in RPG group chats." });
			return;
		}

		return await sendGroupChatRpg({
			msg: "",
			attachmentFiles: validation.attachmentFiles,
			isInternetSearchEnabled: validation.isInternetSearchEnabled,
			isPremiumEndpointPreferred: validation.isPremiumEndpointPreferred,
			skipTurn: true,
			targetChatId: currentChatId ?? undefined
		});
	} finally {
		setSendInFlight(false, sendLockKey);
		if (currentChatId) {
			setSendInFlight(false, currentChatId);
		}
	}
}

// Reports a failed send or regenerate. OpenRouter's free-model limits get their own explanation.
export function showSendErrorToast(title: string, error: any): void {
	if (error instanceof OpenRouterFreeLimitError) {
		warn({ title: error.title, text: error.message });
		return;
	}
	danger({ title, text: JSON.stringify(error?.message || error) });
}

// ================================================================================
// REGENERATE
// ================================================================================

export async function regenerate(modelMessageIndex: number): Promise<void> {
	const targetChatId = chatsService.getCurrentChatId();
	if (!targetChatId) {
		console.error("No chat found");
		return;
	}

	await chatsService.waitForPendingWrites(targetChatId);
	await ensureChatFullyHydratedForWrite(targetChatId);
	const chat = await getChatForWrite(targetChatId);
	if (!chat) {
		console.error("No chat found");
		return;
	}

	if (chat.groupChat) {
		const deletionStart = modelMessageIndex;
		if (deletionStart < 0 || deletionStart >= chat.content.length) {
			console.error("Invalid message index for regeneration");
			return;
		}

		chat.content = chat.content.slice(0, deletionStart);
		pruneTrailingPersonalityMarkers(chat);
		await chatsService.saveChat(chat as any);

		const container = isViewingChat(targetChatId)
			? document.querySelector<HTMLDivElement>(".message-container")
			: null;
		if (container) {
			for (const node of Array.from(container.querySelectorAll<HTMLElement>("[data-chat-index]"))) {
				const indexAttr = node.getAttribute("data-chat-index");
				if (!indexAttr) continue;
				const chatIndex = Number.parseInt(indexAttr, 10);
				if (!Number.isFinite(chatIndex)) continue;
				if (chatIndex >= deletionStart) node.remove();
			}

			for (const block of Array.from(container.querySelectorAll<HTMLDivElement>(".round-block"))) {
				const hasAnyMessages = !!block.querySelector<HTMLElement>("[data-chat-index]");
				if (!hasAnyMessages) block.remove();
			}
		}

		try {
			if (chat.groupChat?.mode === "rpg") {
				await send("", { targetChatId });
			} else {
				warn({ title: "Not supported", text: "Regeneration for dynamic group chats is not supported yet." });
			}
		} catch (error: any) {
			console.error(error);
			showSendErrorToast("Error regenerating message", error);
			helpers.messageContainerScrollToBottom(true);
		}
		return;
	}

	const targetPersonalityId = getSelectedPersonalityId();
	const message = chat.content[modelMessageIndex - 1];
	if (!message) {
		console.error("No message found");
		return;
	}

	const userIndex = modelMessageIndex - 1;
	let deletionStart = userIndex;
	for (let i = userIndex - 1; i >= 0; i--) {
		const candidate = chat.content[i];
		if (!candidate.hidden) break;
		if (candidate.role === "model" && isPersonalityMarker(candidate)) break;
		deletionStart = i;
	}

	try {
		const attachments = await materializeFilesForRegenerate(message.parts[0]?.attachments);

		chat.content = chat.content.slice(0, deletionStart);
		pruneTrailingPersonalityMarkers(chat);
		await chatsService.saveChat(chat as any);

		const container = isViewingChat(targetChatId)
			? document.querySelector<HTMLDivElement>(".message-container")
			: null;
		if (container) {
			const toRemove: Element[] = [];
			for (const child of Array.from(container.children)) {
				const indexAttr = child.getAttribute("data-chat-index");
				if (!indexAttr) continue;
				const chatIndex = Number.parseInt(indexAttr, 10);
				if (!Number.isFinite(chatIndex)) continue;
				if (chatIndex >= deletionStart) toRemove.push(child);
			}
			for (const node of toRemove) node.remove();
		}

		await send(message.parts[0]?.text || "", {
			targetChatId,
			selectedPersonalityId: targetPersonalityId,
			attachmentFiles: attachments
		});
	} catch (error: any) {
		console.error(error);
		showSendErrorToast("Error regenerating message", error);
		helpers.messageContainerScrollToBottom(true);
	}
}

export async function deleteRound(roundIndex: number): Promise<void> {
	const targetChatId = chatsService.getCurrentChatId();
	if (!targetChatId) return;

	await chatsService.waitForPendingWrites(targetChatId);
	await ensureChatFullyHydratedForWrite(targetChatId);
	const chat = await getChatForWrite(targetChatId);
	if (!chat) return;

	const beforeLen = chat.content.length;
	chat.content = (chat.content || []).filter((m) => m.roundIndex !== roundIndex);
	if (chat.content.length === beforeLen) return;

	pruneTrailingPersonalityMarkers(chat);
	await chatsService.saveChat(chat as any);
	if (isViewingChat(targetChatId)) {
		await chatsService.loadChat((chat as any).id, db);
	}
}

export async function regenerateRound(roundIndex: number): Promise<void> {
	const targetChatId = chatsService.getCurrentChatId();
	if (!targetChatId) return;

	await chatsService.waitForPendingWrites(targetChatId);
	await ensureChatFullyHydratedForWrite(targetChatId);
	const chat = await getChatForWrite(targetChatId);
	if (!chat) return;

	const startIndex = (chat.content || []).findIndex((m) => m.roundIndex === roundIndex);
	if (startIndex < 0) return;

	chat.content = chat.content.slice(0, startIndex);
	pruneTrailingPersonalityMarkers(chat);
	await chatsService.saveChat(chat as any);
	if (isViewingChat(targetChatId)) {
		await chatsService.loadChat((chat as any).id, db);
	}

	try {
		if (!settingsService.getSettings().rpgGroupChatsProgressAutomatically) {
			await send("", { targetChatId });
		}
	} catch (error: any) {
		console.error(error);
		showSendErrorToast("Error regenerating round", error);
	}
}

// ================================================================================
// SEND INTERNALS - VALIDATION & CONTEXT
// ================================================================================

interface EarlyValidationSuccess {
	canProceed: true;
	settings: ReturnType<typeof settingsService.getSettings>;
	selectedPersonalityId: string;
	attachmentFiles: FileList;
	historyImageDataUri: string | null;
	isInternetSearchEnabled: boolean;
	isPremiumEndpointPreferred: boolean;
	isImagePremiumEndpointPreferred: boolean;
	imageRoute?: ImageRoute;
	isGroupChat: boolean;
}

interface EarlyValidationFailure {
	canProceed: false;
}

type EarlyValidationResult = EarlyValidationSuccess | EarlyValidationFailure;

interface SendOptions {
	targetChatId?: string;
	selectedPersonalityId?: string;
	attachmentFiles?: FileList;
	historyImageDataUri?: string | null;
}

function isViewingChat(chatId: string): boolean {
	return chatsService.getCurrentChatId() === chatId;
}

function showAttachmentValidationFailures(errors: ReturnType<typeof getAttachmentValidationSummary>["errors"]): void {
	const unsupportedMessages = errors.filter((error) => error.reason === "unsupported").map((error) => error.message);
	const mismatchMessages = errors.filter((error) => error.reason === "mime-mismatch").map((error) => error.message);
	const sizeMessages = errors
		.filter((error) => error.reason === "too-large" || error.reason === "absolute-too-large")
		.map((error) => error.message);

	if (sizeMessages.length) {
		warn({
			title: sizeMessages.length === 1 ? "Attachment too large" : "Attachments too large",
			text: formatFileListForToast(sizeMessages)
		});
	}

	if (mismatchMessages.length) {
		danger({
			title: mismatchMessages.length === 1 ? "File type mismatch" : "File type mismatches",
			text: formatFileListForToast(mismatchMessages)
		});
	}

	if (unsupportedMessages.length) {
		danger({
			title: unsupportedMessages.length === 1 ? "Unsupported file type" : "Unsupported file types",
			text: `${formatFileListForToast(unsupportedMessages)}\nSupported types: ${SUPPORTED_TYPES_LABEL}.`
		});
	}
}

/**
 * Resolves the transport for the currently active image request (editing takes
 * precedence over generation, mirroring the send handler in performSend).
 * Returns null when there is no active image request.
 */
function resolveActiveImageRoute(
	settings: ReturnType<typeof settingsService.getSettings>,
	hasEdgeCredits: boolean
): { resolution: ImageRouteResolution; isEditing: boolean } | null {
	const availability: ImageRouteAvailability = {
		edgeCreditsAvailable: hasEdgeCredits,
		geminiKey: hasGeminiApiKey(),
		openRouterKey: hasOpenRouterApiKey()
	};
	const preferEdge = shouldPreferPremiumImageEndpoint();

	if (isImageEditingActive()) {
		const editModel = IMAGE_MODELS.find((model) => model.editing && model.id === getSelectedEditingModel());
		if (!editModel) {
			return { resolution: { route: null, reason: "byok-not-supported" }, isEditing: true };
		}
		return { resolution: resolveImageModelRoute(editModel, preferEdge, availability), isEditing: true };
	}

	if (isImageModeActive()) {
		const genModel = IMAGE_MODELS.find((model) => model.generation && model.id === settings.imageModel);
		if (!genModel) {
			return { resolution: { route: null, reason: "byok-not-supported" }, isEditing: false };
		}
		return { resolution: resolveImageModelRoute(genModel, preferEdge, availability), isEditing: false };
	}

	return null;
}

function warnImageRouteUnavailable(reason: ImageRouteUnavailableReason, isEditing: boolean): void {
	const action = isEditing ? "edit" : "generate";
	switch (reason) {
		case "edge-no-credits":
			warn({
				title: "Out of image credits",
				text: `You have no image credits left to ${action} images. Add credits, or add an API key for this model's provider and turn off "Use Image Credits".`
			});
			return;
		case "edge-not-supported":
			warn({
				title: "Model needs your own API key",
				text: `This model runs on your own API key. Turn off "Use Image Credits" to ${action} with it.`
			});
			return;
		case "byok-missing-key":
			warn({
				title: "API key required",
				text: `Add an API key for this model's provider, or turn on "Use Image Credits" to ${action} with your credits.`
			});
			return;
		case "byok-not-supported":
			warn({
				title: "Image credits required",
				text: `This model runs on image credits. Turn on "Use Image Credits" to ${action} images with it.`
			});
			return;
	}
}

async function performEarlyValidation(msg: string, options: SendOptions = {}): Promise<EarlyValidationResult> {
	await ensureChatFullyHydratedForWrite(options.targetChatId);
	const settings = settingsService.getSettings();
	const selectedPersonalityId = options.selectedPersonalityId ?? getSelectedPersonalityId();
	const selectedPersonality = await personalityService.get(selectedPersonalityId);
	const isInternetSearchEnabled =
		document.querySelector<HTMLButtonElement>("#btn-internet")?.classList.contains("btn-toggled") ?? false;

	const attachmentsInput = document.querySelector<HTMLInputElement>("#attachments");
	if (!attachmentsInput) {
		console.error("Missing #attachments input in the DOM");
		throw new Error("Missing DOM element");
	}

	const historyImageDataUri = options.historyImageDataUri ?? getCurrentHistoryImageDataUri();

	const attachmentFiles: FileList = options.attachmentFiles ?? cloneFilesToFileList(attachmentsInput.files);

	if (!selectedPersonality) {
		return { canProceed: false };
	}

	const subscription = await supabaseService.getUserSubscription();
	const tier = await supabaseService.getSubscriptionTier(subscription);
	const hasSubscription = tier === "pro" || tier === "pro_plus" || tier === "max";
	const isPremiumEndpointPreferred = hasSubscription && settings.preferPremiumEndpoint;
	const messageLimit = getPremiumMessageCharacterLimit(tier, isPremiumEndpointPreferred);
	const messageLimitState = validateMessagePayloadLimit(msg, messageLimit);
	if (messageLimitState.isOverLimit && messageLimit !== null) {
		warn({
			title: "Message too long",
			text: `Premium endpoint messages are limited to ${messageLimit.toLocaleString()} characters on your current plan.`
		});
		return { canProceed: false };
	}

	const activeEditModel = isImageEditingActive()
		? IMAGE_MODELS.find((model) => model.id === getSelectedEditingModel())
		: undefined;
	const attachmentLimit = activeEditModel?.maxInputImages ?? MAX_ATTACHMENTS;
	const attachmentValidation = getAttachmentValidationSummary(attachmentFiles, attachmentLimit);
	if (attachmentValidation.tooMany) {
		warn({
			title: "Attachment limit reached",
			text: `You can attach up to ${attachmentLimit} files for this request.`
		});
		return { canProceed: false };
	}
	if (attachmentValidation.errors.length) {
		showAttachmentValidationFailures(attachmentValidation.errors);
		return { canProceed: false };
	}

	if (isPremiumEndpointPreferred) {
		settings.model = getValidChatModel(settings.model, {
			hasGeminiAccess: true,
			hasOpenRouterAccess: true,
			isPremiumEndpointPreferred: true
		});
	}
	const imageGenerationAvailability = await supabaseService.isImageGenerationAvailable();
	const isImageRequest = isImageModeActive() || isImageEditingActive();

	// For image requests, the selected image/edit model's provider route decides the
	// transport (edge credits vs BYOK) and whether the request is permitted at all.
	let isImagePremiumEndpointPreferred = false;
	let imageRoute: ImageRoute | undefined;
	if (isImageRequest) {
		const activeImageRoute = resolveActiveImageRoute(settings, imageGenerationAvailability.type === "all");
		if (activeImageRoute && activeImageRoute.resolution.route === null) {
			warnImageRouteUnavailable(activeImageRoute.resolution.reason, activeImageRoute.isEditing);
			return { canProceed: false };
		}
		imageRoute = activeImageRoute?.resolution.route ?? undefined;
		isImagePremiumEndpointPreferred = imageRoute === "edge";
	}

	const hasLocalApiKey = getLocalApiKeyForModel(settings.model, settings).length > 0;

	// The chat-model API-key gate does not apply to image requests: those are gated by
	// the resolved image route above, not by the selected chat model's provider key.
	if (!isImageRequest && !isPremiumEndpointPreferred && !hasLocalApiKey) {
		const providerName = isOpenRouterModel(settings.model) ? "OpenRouter" : "Gemini";
		warn({
			title: `${providerName} API Key Required`,
			text: `Please enter your ${providerName} API key in settings, switch to a model from a provider you already configured, or subscribe to Pro for unlimited access.`,
			actions: isOpenRouterModel(settings.model)
				? [
						{
							label: "Open API Settings",
							onClick(dismiss) {
								dispatchAppEvent("open-settings", { page: "api" });
								dismiss();
							}
						}
					]
				: []
		});
		return { canProceed: false };
	}

	const existingChat = options.targetChatId
		? await getChatForWrite(options.targetChatId)
		: await chatsService.getCurrentChat();
	const groupMode = (existingChat as any)?.groupChat?.mode as "rpg" | "dynamic" | undefined;
	const isGroupChat = groupMode === "rpg" || groupMode === "dynamic";
	const allowsEmptyMessage = groupMode === "rpg";

	if (!msg && !allowsEmptyMessage && (attachmentFiles?.length ?? 0) === 0) {
		return { canProceed: false };
	}

	if (!options.attachmentFiles) {
		attachmentsInput.value = "";
		attachmentsInput.files = new DataTransfer().files;
		clearAttachmentPreviews();
	}

	return {
		canProceed: true,
		settings,
		selectedPersonalityId,
		attachmentFiles,
		historyImageDataUri,
		isInternetSearchEnabled,
		isPremiumEndpointPreferred,
		isImagePremiumEndpointPreferred,
		imageRoute,
		isGroupChat
	};
}

interface SendContext {
	chatId: string;
	userIndex: number;
	modelIndex: number;
	msg: string;
	userMessage: Message;
	modelPlaceholder: Message;
	userMessageElement: HTMLElement;
	responseElement: HTMLElement;
	selectedPersonalityId: string;
	settings: ReturnType<typeof settingsService.getSettings>;
	system: string;
	history: RequestMessage[];
	isInternetSearchEnabled: boolean;
	attachmentFiles: FileList;
	historyImageDataUri: string | null;
	isPremiumEndpointPreferred: boolean;
	isImagePremiumEndpointPreferred: boolean;
	imageRoute?: ImageRoute;
	abortController: AbortController;
	messageContent: Element;
	groundingRendered: Element;
	thinkingWrapper: HTMLElement | null;
	thinkingContentElm: HTMLElement | null;
	ensureThinkingElements: () => void;
}

async function buildSendContext(
	msg: string,
	validation: EarlyValidationSuccess,
	options: SendOptions = {}
): Promise<SendContext | null> {
	const {
		settings,
		selectedPersonalityId,
		attachmentFiles,
		historyImageDataUri,
		isInternetSearchEnabled,
		isPremiumEndpointPreferred,
		isImagePremiumEndpointPreferred,
		imageRoute
	} = validation;

	const system = await getSystemPromptText("chat");

	const currentChat = options.targetChatId
		? await getChatForWrite(options.targetChatId)
		: await createChatIfAbsent(settings, msg, isPremiumEndpointPreferred);

	if (!currentChat) {
		console.error("No current chat found");
		return null;
	}

	const chatId = currentChat.id;

	const selectedPersonality = await personalityService.get(selectedPersonalityId);
	const selectedPersonaForHistory = {
		id: selectedPersonalityId,
		dateAdded: Date.now(),
		lastModified: Date.now(),
		...selectedPersonality!
	};
	const history = await buildChatHistory(currentChat, selectedPersonaForHistory);

	const userMessage: Message = {
		role: "user",
		parts: [{ text: msg, attachments: attachmentFiles }],
		debugInfo: buildUserMessageDebugInfo({
			settings,
			isPremiumEndpointPreferred,
			isImagePremiumEndpointPreferred
		})
	};

	const pendingOriginModel = getPendingOriginModel(settings);
	const modelPlaceholder = createModelPlaceholderMessage(selectedPersonalityId, "", undefined, pendingOriginModel);
	const persistedIndices = await persistMessagesToChat(chatId, [userMessage, modelPlaceholder]);
	if (!persistedIndices) {
		console.error("Failed to persist pending messages");
		return null;
	}

	moveSendInFlight(NEW_CHAT_SEND_LOCK_KEY, chatId);
	const abortController = startGeneration(chatId);
	// Until the context reaches send(), nothing else will end this generation if building it throws.
	try {
		const userMessageElement = isViewingChat(chatId)
			? await insertMessage(userMessage, persistedIndices.startIndex)
			: await messageElement(userMessage, persistedIndices.startIndex);
		if (isViewingChat(chatId)) {
			hljs.highlightAll();
			helpers.messageContainerScrollToBottom(true);
		}

		const responseElement = isViewingChat(chatId)
			? await insertMessage(modelPlaceholder, persistedIndices.startIndex + 1)
			: await messageElement(modelPlaceholder, persistedIndices.startIndex + 1);
		if (isViewingChat(chatId)) {
			helpers.messageContainerScrollToBottom(true);
		}

		const ctx: SendContext = {
			chatId,
			userIndex: persistedIndices.startIndex,
			modelIndex: persistedIndices.startIndex + 1,
			msg,
			userMessage,
			modelPlaceholder,
			userMessageElement,
			responseElement,
			selectedPersonalityId,
			settings,
			system,
			history,
			isInternetSearchEnabled,
			attachmentFiles,
			historyImageDataUri,
			isPremiumEndpointPreferred,
			isImagePremiumEndpointPreferred,
			imageRoute,
			abortController,
			messageContent: responseElement.querySelector(".message-text .message-text-content")!,
			groundingRendered: responseElement.querySelector(".message-grounding-rendered-content")!,
			thinkingWrapper: responseElement.querySelector<HTMLElement>(".message-thinking"),
			thinkingContentElm: responseElement.querySelector<HTMLElement>(".thinking-content"),
			ensureThinkingElements: () => {}
		};

		ctx.ensureThinkingElements = () => {
			rebindResponseElement(ctx);
			ctx.thinkingWrapper ??= ctx.responseElement.querySelector<HTMLElement>(".message-thinking");
			ctx.thinkingContentElm ??= ctx.responseElement.querySelector<HTMLElement>(".thinking-content");

			if (!ctx.thinkingWrapper || !ctx.thinkingContentElm) {
				const header = ctx.responseElement.querySelector(".message-header");
				const { wrapper, content } = createThinkingUiElements();
				ctx.thinkingWrapper = wrapper;
				ctx.thinkingContentElm = content;
				header?.insertAdjacentElement("afterend", ctx.thinkingWrapper);
			}
		};

		return ctx;
	} catch (error) {
		endGenerationIfCurrent(chatId, abortController);
		throw error;
	}
}

// ================================================================================
// SEND HANDLERS - TEXT CHAT
// ================================================================================

async function handleTextChat(ctx: SendContext): Promise<HTMLElement | undefined> {
	const { settings, chatId, isPremiumEndpointPreferred } = ctx;
	const provider = providerForModel(settings.model, isPremiumEndpointPreferred);
	let reply: GenerateReply = { content: [], text: "", reasoning: "", grounding: "" };

	if (settings.streamResponses) {
		activeStreamingSessionByChatId.set(chatId, { render: () => renderStreamingReply(ctx, reply) });
	}
	if (settings.enableThinking && modelSupportsThinking(settings.model)) {
		ctx.ensureThinkingElements();
	}

	try {
		reply = await generate({
			...replySettings(settings),
			provider,
			purpose: "chat",
			chatId,
			system: ctx.system,
			history: ctx.history,
			prompt: { text: ctx.msg, files: Array.from(ctx.attachmentFiles) },
			webSearch: ctx.isInternetSearchEnabled,
			signal: ctx.abortController.signal,
			onRequestId: (requestId) => {
				addRequestSlug(ctx.userMessage, requestId);
			},
			onUpdate: async (partial) => {
				reply = partial;
				await renderStreamingReply(ctx, partial);
			}
		});
	} catch (error) {
		if (!isAbortError(error, ctx.abortController)) return await handleError(ctx, error);
		return await finalizeReply(ctx, error instanceof GenerateAbortedError ? error.reply : reply, true);
	} finally {
		activeStreamingSessionByChatId.delete(chatId);
	}

	if (reply.finishReason === "blocked" && provider === "gemini") showGeminiBlockedToast(reply.blockReason);
	return await finalizeReply(ctx, reply, false);
}

/** Saves the model's message together with the user's, which now knows its request id. */
async function saveModelMessage(ctx: SendContext, message: Message, scroll?: boolean): Promise<void> {
	await updateChatMessages(ctx.chatId, [
		withRequestSlugsOf(ctx.userMessage, ctx.userIndex),
		{ index: ctx.modelIndex, change: () => message }
	]);
	await finalizeResponseElement({
		chatId: ctx.chatId,
		messageIndex: ctx.modelIndex,
		responseElement: ctx.responseElement,
		message,
		scroll
	});
	endGeneration(ctx.chatId);
}

async function handleError(ctx: SendContext, error: unknown): Promise<never> {
	console.error(error);
	await saveModelMessage(ctx, createModelErrorMessage(ctx.selectedPersonalityId, ctx.settings.model));
	throw error;
}

async function finalizeReply(ctx: SendContext, reply: GenerateReply, interrupted: boolean): Promise<HTMLElement> {
	const message = createReplyMessage(reply, {
		personalityid: ctx.selectedPersonalityId,
		originModel: ctx.settings.model,
		...(interrupted ? { interrupted } : {})
	});
	if (interrupted && !reply.text.trim() && !message.generatedImages) {
		message.parts.push({ text: "*Response interrupted.*" });
	}

	await saveModelMessage(ctx, message, interrupted);
	hljs.highlightAll();
	helpers.messageContainerScrollToBottom();
	if (
		ctx.isPremiumEndpointPreferred &&
		message.generatedImages &&
		getChatModelDefinition(ctx.settings.model)?.consumesImageCredits
	) {
		void supabaseService.refreshImageGenerationRecord();
	}
	return ctx.userMessageElement;
}

// ================================================================================
// SEND HANDLERS - IMAGE GENERATION
// ================================================================================

const IMAGE_GENERATION_SLUG = "handle-max-request-x";
const IMAGE_EDITING_SLUG = "handle-edit-request-x";

function getImageModel(modelId: string, capability: "generation" | "editing") {
	const model = IMAGE_MODELS.find((candidate) => candidate.id === modelId && candidate[capability]);
	if (!model) {
		throw new Error(`Selected image ${capability} model is unavailable.`);
	}
	return model;
}

function dataUriToImage(dataUri: string): { mimeType: string; data: string } {
	const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
	if (!match) {
		throw new Error("Image data is not a valid base64 data URI.");
	}
	return { mimeType: match[1], data: match[2] };
}

async function failImageRequest(
	ctx: SendContext,
	originModel: string,
	kind: "generation" | "editing",
	error: unknown
): Promise<HTMLElement> {
	const title = kind === "generation" ? "Image generation failed" : "Image editing failed";
	const message = error instanceof Error ? error.message : "An unexpected error occurred.";
	danger({ title, text: message });
	const modelMessage =
		kind === "generation"
			? createImageGenerationErrorMessage(ctx.selectedPersonalityId, originModel)
			: createImageEditingErrorMessage(ctx.selectedPersonalityId, originModel);
	await saveModelMessage(ctx, modelMessage);
	return ctx.userMessageElement;
}

async function completeImageRequest(args: {
	ctx: SendContext;
	originModel: string;
	text: string;
	image: { base64: string; mimeType: string };
	refreshCredits: boolean;
}): Promise<HTMLElement> {
	const modelMessage = createReplyMessage(
		{
			content: [
				{ type: "text", text: args.text, signature: UNSIGNED_MODEL_CONTENT },
				{
					type: "image",
					mimeType: args.image.mimeType,
					data: args.image.base64,
					signature: UNSIGNED_MODEL_CONTENT
				}
			],
			text: args.text,
			reasoning: "",
			grounding: ""
		},
		{ personalityid: args.ctx.selectedPersonalityId, originModel: args.originModel }
	);
	await saveModelMessage(args.ctx, modelMessage);
	if (args.refreshCredits) {
		void supabaseService.refreshImageGenerationRecord();
	}
	return args.ctx.userMessageElement;
}

/** Draws or edits an image on the user's own API key. */
async function requestImageWithOwnKey(args: {
	provider: "gemini" | "openrouter";
	model: string;
	prompt: string;
	images?: string[];
	signal: AbortSignal;
}): Promise<{ base64: string; mimeType: string }> {
	const reply = await generate({
		provider: args.provider,
		model: args.model,
		purpose: "chat",
		prompt: { text: args.prompt, images: args.images?.map(dataUriToImage) },
		imageOnly: true,
		signal: args.signal
	});
	const image = reply.content.find((part) => part.type === "image");
	if (!image?.data) {
		throw new Error(`${args.provider === "gemini" ? "Google" : "OpenRouter"} did not return an image.`);
	}
	return { base64: image.data, mimeType: image.mimeType };
}

async function handleImageGeneration(ctx: SendContext): Promise<HTMLElement | undefined> {
	const imageGenerationModel = ctx.settings.imageModel || DEFAULT_IMAGE_MODEL;
	try {
		const model = getImageModel(imageGenerationModel, "generation");
		let image: { base64: string; mimeType: string };
		if (ctx.imageRoute === "edge") {
			const response = await fetch(`${SUPABASE_URL}/functions/v1/${IMAGE_GENERATION_SLUG}`, {
				method: "POST",
				headers: { ...(await getAuthHeaders()), "Content-Type": "application/json" },
				body: JSON.stringify({
					prompt: ctx.msg,
					model: model.id,
					loras: loraService.getLoraState(),
					negative_prompt: ""
				}),
				signal: ctx.abortController.signal
			});
			if (!response.ok) {
				const errorData = await response.json().catch(() => ({}));
				addRequestSlug(ctx.userMessage, errorData?.requestId);
				throw new Error(errorData?.error || `Image endpoint error: ${response.status}`);
			}
			addRequestSlug(ctx.userMessage, response.headers.get("X-Request-Id") ?? undefined);
			image = {
				base64: await helpers.arrayBufferToBase64(await response.arrayBuffer()),
				mimeType: response.headers.get("Content-Type") || "image/png"
			};
		} else if (ctx.imageRoute === "google") {
			image = await requestImageWithOwnKey({
				provider: "gemini",
				model: model.id,
				prompt: ctx.msg,
				signal: ctx.abortController.signal
			});
		} else if (ctx.imageRoute === "openrouter") {
			image = await requestImageWithOwnKey({
				provider: "openrouter",
				model: model.openRouterModelId || model.id,
				prompt: ctx.msg,
				signal: ctx.abortController.signal
			});
		} else {
			throw new Error("No image route is available.");
		}

		return await completeImageRequest({
			ctx,
			originModel: model.id,
			text: "Here's the image you requested~",
			image,
			refreshCredits: ctx.imageRoute === "edge"
		});
	} catch (error) {
		return await failImageRequest(ctx, imageGenerationModel, "generation", error);
	}
}

// ================================================================================
// SEND HANDLERS - IMAGE EDITING
// ================================================================================

async function handleImageEditing(ctx: SendContext): Promise<HTMLElement | undefined> {
	const imagesToEdit: string[] = [];

	const imageAttachments = Array.from(ctx.attachmentFiles).filter((f) => f.type.startsWith("image/"));
	if (imageAttachments.length > 0) {
		for (const file of imageAttachments) {
			const dataUri = await helpers.fileToBase64(file);
			const fullDataUri = `data:${file.type};base64,${dataUri}`;
			imagesToEdit.push(fullDataUri);
		}
	} else {
		if (ctx.historyImageDataUri) {
			imagesToEdit.push(ctx.historyImageDataUri);
		}
	}

	if (imagesToEdit.length === 0) {
		danger({ title: "No images to edit", text: "Please attach an image or select an image for editing." });
		await removeChatMessageRange(ctx.chatId, ctx.userIndex, 2);
		ctx.responseElement.remove();
		ctx.userMessageElement.remove();
		endGeneration(ctx.chatId);
		return;
	}

	const editingModel = getSelectedEditingModel();
	const model = getImageModel(editingModel, "editing");
	const maxImages = model.maxInputImages;
	if (maxImages && imagesToEdit.length > maxImages) {
		const modelName = editingModel.charAt(0).toUpperCase() + editingModel.slice(1);
		warn({
			title: `${modelName} supports up to ${maxImages} image${maxImages > 1 ? "s" : ""}`,
			text: `Only the first ${maxImages} image${maxImages > 1 ? "s" : ""} will be used for editing.`
		});
		imagesToEdit.splice(maxImages);
	}

	try {
		let image: { base64: string; mimeType: string };
		if (ctx.imageRoute === "edge") {
			const response = await fetch(`${SUPABASE_URL}/functions/v1/${IMAGE_EDITING_SLUG}`, {
				method: "POST",
				headers: { ...(await getAuthHeaders()), "Content-Type": "application/json" },
				body: JSON.stringify({ images: imagesToEdit, prompt: ctx.msg, editingModel: model.id }),
				signal: ctx.abortController.signal
			});
			const result = await response.json().catch(() => ({}));
			addRequestSlug(ctx.userMessage, result?.requestId ?? response.headers.get("X-Request-Id") ?? undefined);
			if (!response.ok) {
				throw new Error(result?.error || `Image endpoint error: ${response.status}`);
			}
			if (!result?.image) {
				throw new Error("No image data returned from server.");
			}
			image = { base64: result.image, mimeType: result.mimeType || "image/png" };
		} else if (ctx.imageRoute === "google") {
			image = await requestImageWithOwnKey({
				provider: "gemini",
				model: model.id,
				prompt: ctx.msg,
				images: imagesToEdit,
				signal: ctx.abortController.signal
			});
		} else if (ctx.imageRoute === "openrouter") {
			image = await requestImageWithOwnKey({
				provider: "openrouter",
				model: model.openRouterModelId || model.id,
				prompt: ctx.msg,
				images: imagesToEdit,
				signal: ctx.abortController.signal
			});
		} else {
			throw new Error("No image route is available.");
		}

		return await completeImageRequest({
			ctx,
			originModel: model.id,
			text: "Here's your edited image~",
			image,
			refreshCredits: ctx.imageRoute === "edge"
		});
	} catch (error) {
		return await failImageRequest(ctx, editingModel, "editing", error);
	}
}

// ================================================================================
// EXPORTS FOR RPG GROUP CHAT MODULE
// ================================================================================

export {
	startGeneration,
	endGeneration,
	endGenerationIfCurrent,
	createModelPlaceholderMessage,
	createModelErrorMessage,
	buildMessageDebugInfo,
	buildUserMessageDebugInfo,
	showGeminiBlockedToast,
	finalizeResponseElement,
	ensureThinkingUiOnMessageElement,
	isPersonalityMarker,
	getPersonalityMarkerInfo,
	isLegacyPersonalityIntro,
	pruneTrailingPersonalityMarkers,
	buildPersonalityInstructionMessages
};

export type { RpgInputArgs };
