/**
 * RPG Group Chat implementation.
 * Handles turn-based group chat with multiple AI personas and optional narrator.
 *
 * This is an internal module used by Message.service.ts - not a standalone service.
 */

import hljs from "highlight.js";

import type { Message } from "../types/Message";
import type { DbChat } from "../types/Chat";
import type { GenerateReply, GenerateRequest } from "../types/Generate";
import {
	DEFAULT_GEMINI_CHAT_MODEL,
	getPremiumEndpointChatModel,
	getPreferredNarratorLocalModel
} from "../types/Models";
import type {
	GroupChatParticipantPersona,
	RpgContext,
	ParticipantMeta,
	NarratorMode,
	GroupTurnDecision
} from "../types/GroupChat";

import * as settingsService from "./Settings.service";
import { generate, providerForModel, replySettings } from "./Generate.service";
import * as personalityService from "./Personality.service";
import * as chatsService from "./Chats.service";
import * as helpers from "../utils/helpers";
import { getUserProfile } from "./Supabase.service";
import { parseMarkdownToHtml } from "./Parser.service";
import { messageElement } from "../components/dynamic/message";

import { NARRATOR_PERSONALITY_ID, isPersonalityMarker, isLegacyPersonalityIntro } from "../utils/personalityMarkers";

import {
	buildGroupChatRosterSystemPrompt,
	buildSpeakerToneExamplesSystemPrompt,
	stripLeadingSpeakerPrefix
} from "../utils/chatHistory";

import { buildGroupChatHistory } from "../utils/groupChatHistory";
import { dispatchAppEvent } from "../events";

import {
	addRequestSlug,
	startGeneration,
	endGeneration,
	endGenerationIfCurrent,
	insertMessage,
	persistMessagesToChat,
	getChatForWrite,
	getSystemPromptText,
	createModelPlaceholderMessage,
	createModelErrorMessage,
	buildMessageDebugInfo,
	buildUserMessageDebugInfo,
	showGeminiBlockedToast,
	ensureThinkingUiOnMessageElement,
	withRequestSlugsOf
} from "./Message.service";

// ================================================================================
// CONSTANTS
// ================================================================================

export const USER_SKIP_TURN_MARKER_TEXT = "__user_skip_turn__";
const AI_SKIP_TURN_MARKER_TEXT = "__ai_skip_turn__";

const GROUP_TURN_DECISION_SCHEMA = {
	type: "object",
	additionalProperties: false,
	properties: {
		kind: {
			type: "string",
			enum: ["reply", "skip"],
			description: "Whether the participant replies this turn or skips."
		},
		text: {
			type: ["string", "null"],
			description: "If kind is 'reply', the message text to send. Otherwise null."
		}
	},
	required: ["kind", "text"]
};

// ================================================================================
// PUBLIC API
// ================================================================================

export interface RpgInputArgs {
	msg: string;
	attachmentFiles: FileList;
	isInternetSearchEnabled: boolean;
	isPremiumEndpointPreferred: boolean;
	skipTurn: boolean;
	targetChatId?: string;
}

export async function sendGroupChatRpg(args: RpgInputArgs): Promise<HTMLElement | undefined> {
	const ctx = await buildRpgContext(args);
	if (!ctx) return;

	// Every early return below ends the generation, but a save that throws would skip them all.
	try {
		const { abortController: currentAbortController, currentRoundIndex, narratorEnabled } = ctx;

		// Narrator before first round
		if (narratorEnabled && !currentAbortController?.signal.aborted) {
			await handleNarratorBeforeFirst(ctx);
		}

		// Refresh working chat
		const workingChat = await getChatForWrite(ctx.chatId);
		if (!workingChat) {
			endGeneration(ctx.chatId);
			return;
		}
		ctx.workingChat = workingChat;

		let userElm: HTMLElement | undefined = undefined;

		// Insert user message if provided
		if (args.msg) {
			userElm = await insertUserMessage(ctx);
			if (!userElm) {
				endGeneration(ctx.chatId);
				return;
			}
		}

		// Calculate next participants
		const { nextParticipants, stoppedForUser, startsNewRound, nextSpeakerId } = calculateNextParticipants(ctx);

		// Build metadata for participants
		const participantMeta = await buildParticipantMeta(nextParticipants);

		// Execute AI turns
		let executedAiTurns = 0;
		for (const meta of participantMeta) {
			if (currentAbortController?.signal.aborted) {
				endGeneration(ctx.chatId);
				return userElm;
			}

			// 5% chance of mid-round narrator interjection
			if (narratorEnabled && Math.random() < 0.05) {
				await handleNarratorInterjection(ctx);
			}

			const result = await executeParticipantTurn({ ctx, meta, participantMeta });

			if (!result.continueLoop) {
				endGeneration(ctx.chatId);
				return userElm;
			}

			executedAiTurns += 1;

			const updatedChat = await getChatForWrite(ctx.chatId);
			if (!updatedChat) {
				endGeneration(ctx.chatId);
				return userElm;
			}
			ctx.workingChat = updatedChat;
		}

		// Narrator after round: only when the round actually completes
		// (i.e. after the last participant speaks and the next turn would start a new round).
		const userCompletedTurn = !!args.msg || !!args.skipTurn;
		const completedAiTurnThisCall = executedAiTurns > 0;
		const roundHasAiTurns = hasAiTurnInRound(ctx.workingChat, currentRoundIndex);
		const aiCycleCompleted = completedAiTurnThisCall && startsNewRound;
		const userClosedRound = userCompletedTurn && startsNewRound && roundHasAiTurns;
		if (narratorEnabled && (aiCycleCompleted || userClosedRound) && !currentAbortController?.signal.aborted) {
			await handleNarratorAfterRound(ctx);
		}

		// Dispatch round state for UI
		dispatchRoundState({
			chatId: ctx.chatId,
			userCompletedTurn,
			currentRoundIndex,
			stoppedForUser,
			startsNewRound,
			nextSpeakerId
		});

		endGeneration(ctx.chatId);
		return userElm;
	} finally {
		endGenerationIfCurrent(ctx.chatId, ctx.abortController);
	}
}

// ================================================================================
// CONTEXT BUILDING
// ================================================================================

async function buildRpgContext(args: RpgInputArgs): Promise<RpgContext | null> {
	const settings = settingsService.getSettings();

	let workingChat = args.targetChatId
		? await getChatForWrite(args.targetChatId)
		: await chatsService.getCurrentChat();
	if (!workingChat) {
		console.error("Group chat send called without an active chat");
		return null;
	}

	const groupChat = (workingChat as any).groupChat as any;
	const rpg = groupChat?.rpg as any;
	const turnOrder: string[] = Array.isArray(rpg?.turnOrder) ? rpg.turnOrder : [];
	const scenarioPrompt: string = (rpg?.scenarioPrompt ?? "").toString();
	const narratorEnabled: boolean = !!rpg?.narratorEnabled;
	const participants: string[] = Array.isArray(groupChat?.participantIds) ? groupChat.participantIds : [];

	const effectiveOrder = buildEffectiveTurnOrder({ participants, turnOrder });
	const currentRoundIndex = calculateCurrentRoundIndex(workingChat, effectiveOrder);

	// Handle skip turn marker persistence
	if (args.skipTurn && !args.msg) {
		const updatedChat = await persistSkipTurnMarkerIfNeeded(workingChat, currentRoundIndex);
		if (!updatedChat) return null;
		workingChat = updatedChat;
	}

	const chatId = workingChat.id;
	const abortController = startGeneration(chatId);
	// Until the context reaches its caller, nothing else will end this generation if building it throws.
	try {
		const userName = await getUserDisplayName();
		const { participantPersonas, speakerNameById } = await buildParticipantData(participants);
		const allParticipantNames = participantPersonas.map((p) => p.name);

		const rosterSystemPrompt = buildGroupChatRosterSystemPrompt({
			participantPersonas,
			userName,
			scenarioPrompt,
			narratorEnabled
		});

		return {
			msg: args.msg,
			chatId,
			attachmentFiles: args.attachmentFiles,
			isInternetSearchEnabled: args.isInternetSearchEnabled,
			isPremiumEndpointPreferred: args.isPremiumEndpointPreferred,
			skipTurn: !!args.skipTurn,
			settings,
			workingChat,
			currentRoundIndex,
			rootUserMessageIndex: undefined,
			rootUserMessageRef: undefined,
			turnOrder,
			scenarioPrompt,
			narratorEnabled,
			participants,
			participantPersonas,
			speakerNameById,
			allParticipantNames,
			userName,
			rosterSystemPrompt,
			abortController
		};
	} catch (error) {
		endGenerationIfCurrent(chatId, abortController);
		throw error;
	}
}

function isViewingChat(chatId: string): boolean {
	return chatsService.getCurrentChatId() === chatId;
}

/** Saves an AI or narrator message, and notes its request on the user message that started the turn. */
async function persistReply(
	ctx: RpgContext,
	message: Message,
	requestSlug?: string
): Promise<{ startIndex: number } | null> {
	const { rootUserMessageIndex: rootIndex, rootUserMessageRef: root } = ctx;
	addRequestSlug(root, requestSlug);
	const updates = root && rootIndex !== undefined && requestSlug ? [withRequestSlugsOf(root, rootIndex)] : [];
	return await persistMessagesToChat(ctx.chatId, [message], updates);
}

async function replacePlaceholderWithPersistedMessage(args: {
	chatId: string;
	messageIndex: number;
	message: Message;
	placeholderElm?: HTMLElement;
}): Promise<void> {
	if (!isViewingChat(args.chatId)) return;

	const connectedTarget = args.placeholderElm?.isConnected
		? args.placeholderElm
		: document.querySelector<HTMLElement>(`[data-chat-index="${args.messageIndex}"]`);

	const newElm = await messageElement(args.message, args.messageIndex);
	if (connectedTarget) {
		connectedTarget.replaceWith(newElm);
	} else {
		await insertMessage(args.message, args.messageIndex);
	}

	hljs.highlightAll();
	helpers.messageContainerScrollToBottom(true);
}

function calculateCurrentRoundIndex(chat: DbChat, effectiveOrder: string[]): number {
	const chatContent = chat?.content ?? [];
	const roundIndices = chatContent.filter((m) => typeof m.roundIndex === "number").map((m) => m.roundIndex as number);

	if (roundIndices.length === 0) return 1;

	const maxRoundIndex = Math.max(...roundIndices);

	const anyNonNarratorTurnInMaxRound = chatContent.some((m) => {
		if (!m || m.roundIndex !== maxRoundIndex) return false;
		if (isPersonalityMarker(m)) return false;
		if (isLegacyPersonalityIntro(m)) return false;

		if (isUserSkipTurnMarker(m as Message)) return true;

		if (m.hidden) return false;

		if (m.role === "user") return true;
		if (m.role === "model" && m.personalityid === NARRATOR_PERSONALITY_ID) return false;
		return typeof m.personalityid === "string";
	});

	if (!anyNonNarratorTurnInMaxRound) return maxRoundIndex;

	const lastTurnMessageInMaxRound = (() => {
		for (let i = chatContent.length - 1; i >= 0; i--) {
			const candidate = chatContent[i];
			if (!candidate || candidate.roundIndex !== maxRoundIndex) continue;
			if (isPersonalityMarker(candidate)) continue;
			if (isLegacyPersonalityIntro(candidate)) continue;
			if (candidate.role === "model" && candidate.personalityid === NARRATOR_PERSONALITY_ID) continue;
			if (
				candidate.hidden &&
				!isUserSkipTurnMarker(candidate as Message) &&
				!isAiSkipTurnMarker(candidate as Message)
			)
				continue;
			return candidate;
		}
		return undefined;
	})();

	if (!lastTurnMessageInMaxRound) return maxRoundIndex;

	const lastSpeakerId = isUserSkipTurnMarker(lastTurnMessageInMaxRound as Message)
		? "user"
		: lastTurnMessageInMaxRound.role === "user"
			? "user"
			: lastTurnMessageInMaxRound.personalityid;

	const lastSpeakerIndex = effectiveOrder.indexOf(String(lastSpeakerId));
	if (lastSpeakerIndex === -1) return maxRoundIndex;

	const userIndex = effectiveOrder.indexOf("user");
	if (userIndex === -1) return maxRoundIndex;

	const nextIndex = (lastSpeakerIndex + 1) % effectiveOrder.length;
	const nextSpeaker = effectiveOrder[nextIndex];

	// A new round begins when the turn order cycles back to the start.
	// This keeps the user's message and the following AI replies grouped
	// under the same round, regardless of where "user" appears in the order.
	return nextSpeaker === effectiveOrder[0] ? maxRoundIndex + 1 : maxRoundIndex;
}

function buildEffectiveTurnOrder(args: { participants: string[]; turnOrder: string[] }): string[] {
	// Important: ensure a stable, cycle-based order.
	// If a turnOrder is explicitly configured, its first element is the
	// canonical start-of-round marker (this supports placing the user first).
	// Otherwise we fall back to args.participants[0].
	const base = args.turnOrder.length > 0 ? args.turnOrder : [...args.participants, "user"];
	const withUser = base.includes("user") ? base : [...base, "user"];

	const canonicalStart = args.turnOrder.length > 0 ? args.turnOrder[0] : args.participants[0];
	if (!canonicalStart) return withUser;

	const startIndex = withUser.indexOf(canonicalStart);
	if (startIndex <= 0) return withUser;

	return [...withUser.slice(startIndex), ...withUser.slice(0, startIndex)];
}

async function persistSkipTurnMarkerIfNeeded(chat: DbChat, currentRoundIndex: number): Promise<DbChat | null> {
	const chatContent = chat?.content ?? [];
	const hasSkipMarkerForRound = chatContent.some((m: Message) => {
		if (!m || m.role !== "user" || !m.hidden || m.roundIndex !== currentRoundIndex) return false;
		const parts = Array.isArray(m.parts) ? m.parts : [];
		return parts.some((p: any) => (p?.text ?? "").toString() === USER_SKIP_TURN_MARKER_TEXT);
	});

	if (!hasSkipMarkerForRound) {
		const skipMarker: Message = {
			role: "user",
			hidden: true,
			roundIndex: currentRoundIndex,
			parts: [{ text: USER_SKIP_TURN_MARKER_TEXT }]
		};
		const persisted = await persistMessagesToChat(chat.id, [skipMarker]);
		if (!persisted) return null;
		if (isViewingChat(chat.id)) {
			await insertMessage(skipMarker, persisted.startIndex);
			helpers.messageContainerScrollToBottom(true);
		}
		return (await getChatForWrite(chat.id)) ?? null;
	}

	return chat;
}

async function getUserDisplayName(): Promise<string> {
	try {
		const userProfile = await getUserProfile();
		return userProfile?.preferredName || "User";
	} catch {
		return "User";
	}
}

async function buildParticipantData(participants: string[]): Promise<{
	participantPersonas: GroupChatParticipantPersona[];
	speakerNameById: Map<string, string>;
}> {
	const participantPersonas: GroupChatParticipantPersona[] = [];
	const speakerNameById = new Map<string, string>();
	speakerNameById.set(NARRATOR_PERSONALITY_ID, "Narrator");

	for (const personaId of participants) {
		const persona = await personalityService.get(personaId);
		const name = (persona?.name || "Unknown").toString();
		speakerNameById.set(personaId, name);
		participantPersonas.push({
			id: personaId,
			name,
			description: (persona?.description ?? "").toString(),
			prompt: (persona?.prompt ?? "").toString(),
			aggressiveness: Number((persona as any)?.aggressiveness ?? 0),
			sensuality: Number((persona as any)?.sensuality ?? 0),
			independence: Number((persona as any)?.independence ?? 0)
		});
	}

	return { participantPersonas, speakerNameById };
}

// ================================================================================
// TURN CALCULATION
// ================================================================================

function calculateNextParticipants(ctx: RpgContext): {
	nextParticipants: string[];
	stoppedForUser: boolean;
	startsNewRound: boolean;
	nextSpeakerId?: string;
} {
	const effectiveOrder = buildEffectiveTurnOrder({ participants: ctx.participants, turnOrder: ctx.turnOrder });
	const startIndex = calculateLastSpeakerIndex(ctx, effectiveOrder);
	const shouldAutoProgress = !!ctx.settings?.rpgGroupChatsProgressAutomatically;

	const nextParticipants: string[] = [];
	let stoppedForUser = false;
	let startsNewRound = false;

	if (effectiveOrder.length === 0) return { nextParticipants, stoppedForUser, startsNewRound };

	// Manual mode: after the user acts, we pause immediately (no AI auto-run).
	// The next speaker is the one immediately after the user's message/skip.
	if (!shouldAutoProgress && (ctx.msg || ctx.skipTurn)) {
		const nextIndex = (startIndex + 1 + effectiveOrder.length) % effectiveOrder.length;
		const nextId = effectiveOrder[nextIndex];

		stoppedForUser = nextId === "user";
		startsNewRound = nextId === effectiveOrder[0];
		return { nextParticipants, stoppedForUser, startsNewRound, nextSpeakerId: nextId };
	}

	// Auto-progress: run forward through the CURRENT round only.
	if (shouldAutoProgress) {
		const firstIndex = startIndex < 0 ? 0 : startIndex + 1;
		for (let idx = firstIndex; idx < effectiveOrder.length; idx++) {
			const id = effectiveOrder[idx];
			if (id === "user") {
				stoppedForUser = true;
				break;
			}
			nextParticipants.push(id);
		}

		// Calculate who is next AFTER the scheduled participants
		const lastScheduledIndex =
			nextParticipants.length > 0
				? effectiveOrder.indexOf(nextParticipants[nextParticipants.length - 1])
				: startIndex;
		const nextIndex = (lastScheduledIndex + 1) % effectiveOrder.length;
		const nextId = effectiveOrder[nextIndex];

		startsNewRound = !stoppedForUser;
		return { nextParticipants, stoppedForUser, startsNewRound, nextSpeakerId: nextId };
	}

	// Manual mode (continue pressed): execute exactly one AI turn, then pause.
	const nextIndex = (startIndex + 1 + effectiveOrder.length) % effectiveOrder.length;
	const nextId = effectiveOrder[nextIndex];
	const afterNextIndex = (nextIndex + 1) % effectiveOrder.length;
	const afterNextId = effectiveOrder[afterNextIndex];

	if (nextId === "user") {
		stoppedForUser = true;
		startsNewRound = nextId === effectiveOrder[0];
		return { nextParticipants, stoppedForUser, startsNewRound, nextSpeakerId: nextId };
	} else {
		nextParticipants.push(nextId);
		stoppedForUser = afterNextId === "user";
		startsNewRound = afterNextId === effectiveOrder[0];
		return { nextParticipants, stoppedForUser, startsNewRound, nextSpeakerId: afterNextId };
	}
}

function calculateLastSpeakerIndex(ctx: RpgContext, effectiveOrder: string[]): number {
	const content = ctx.workingChat?.content ?? [];

	const currentRoundHasAnyTurnMessages = content.some((m) => {
		if (!m || m.roundIndex !== ctx.currentRoundIndex) return false;
		if (isPersonalityMarker(m)) return false;
		if (isLegacyPersonalityIntro(m)) return false;
		if (isAnySkipTurnMarker(m as Message)) return true;
		if (m.hidden) return false;
		if (m.role === "user") return true;
		return typeof m.personalityid === "string" && m.personalityid !== NARRATOR_PERSONALITY_ID;
	});

	if (!currentRoundHasAnyTurnMessages) return -1;

	const lastTurnMessageInRound = (() => {
		for (let i = content.length - 1; i >= 0; i--) {
			const candidate = content[i];
			if (!candidate || candidate.roundIndex !== ctx.currentRoundIndex) continue;
			if (isPersonalityMarker(candidate)) continue;
			if (isLegacyPersonalityIntro(candidate)) continue;
			if (candidate.role === "model" && candidate.personalityid === NARRATOR_PERSONALITY_ID) continue;
			if (
				candidate.hidden &&
				!isUserSkipTurnMarker(candidate as Message) &&
				!isAiSkipTurnMarker(candidate as Message)
			)
				continue;
			return candidate;
		}
		return undefined;
	})();

	if (lastTurnMessageInRound) {
		const lastSpeakerId = isAnySkipTurnMarker(lastTurnMessageInRound as Message)
			? isUserSkipTurnMarker(lastTurnMessageInRound as Message)
				? "user"
				: lastTurnMessageInRound.personalityid
			: lastTurnMessageInRound.role === "user"
				? "user"
				: lastTurnMessageInRound.personalityid;
		const lastSpeakerIndex = effectiveOrder.indexOf(String(lastSpeakerId));
		return lastSpeakerIndex !== -1 ? lastSpeakerIndex : -1;
	}

	return -1;
}

function isUserSkipTurnMarker(message: Message): boolean {
	if (!message || message.role !== "user" || !message.hidden) return false;
	const parts = Array.isArray(message.parts) ? message.parts : [];
	return parts.some((part: any) => (part?.text ?? "").toString() === USER_SKIP_TURN_MARKER_TEXT);
}

function isAiSkipTurnMarker(message: Message): boolean {
	if (!message || message.role !== "model" || !message.hidden) return false;
	const parts = Array.isArray(message.parts) ? message.parts : [];
	return parts.some((part: any) => (part?.text ?? "").toString() === AI_SKIP_TURN_MARKER_TEXT);
}

function isAnySkipTurnMarker(message: Message): boolean {
	return isUserSkipTurnMarker(message) || isAiSkipTurnMarker(message);
}

function hasAiTurnInRound(chat: DbChat, roundIndex: number): boolean {
	const content = chat?.content ?? [];
	return content.some((m) => {
		if (!m || m.roundIndex !== roundIndex) return false;
		if (isPersonalityMarker(m)) return false;
		if (isLegacyPersonalityIntro(m)) return false;
		if (m.role !== "model") return false;
		if (m.personalityid === NARRATOR_PERSONALITY_ID) return false;
		if (isAiSkipTurnMarker(m as Message)) return true;
		return !m.hidden;
	});
}

async function persistAiSkipTurnMarker(args: {
	chatId: string;
	personaId: string;
	currentRoundIndex: number;
}): Promise<void> {
	const chat = await getChatForWrite(args.chatId);
	const chatContent = chat?.content ?? [];

	const hasSkipMarkerForRound = chatContent.some((m: Message) => {
		if (!m || m.role !== "model" || !m.hidden || m.roundIndex !== args.currentRoundIndex) return false;
		if (m.personalityid !== args.personaId) return false;
		const parts = Array.isArray(m.parts) ? m.parts : [];
		return parts.some((p: any) => (p?.text ?? "").toString() === AI_SKIP_TURN_MARKER_TEXT);
	});

	if (hasSkipMarkerForRound) return;

	const skipMarker: Message = {
		role: "model",
		personalityid: args.personaId,
		hidden: true,
		roundIndex: args.currentRoundIndex,
		parts: [{ text: AI_SKIP_TURN_MARKER_TEXT }]
	};

	await persistMessagesToChat(args.chatId, [skipMarker]);
}

async function buildParticipantMeta(participantIds: string[]): Promise<ParticipantMeta[]> {
	const meta: ParticipantMeta[] = [];
	for (const personaId of participantIds) {
		const persona = await personalityService.get(personaId);
		meta.push({
			id: personaId,
			name: persona?.name || "Unknown",
			independence: Math.max(0, Math.min(3, Number((persona as any)?.independence ?? 0)))
		});
	}
	return meta;
}

// ================================================================================
// USER MESSAGE INSERTION
// ================================================================================

async function insertUserMessage(ctx: RpgContext): Promise<HTMLElement | undefined> {
	const userMessage: Message = {
		role: "user",
		parts: [{ text: ctx.msg, attachments: ctx.attachmentFiles }],
		roundIndex: ctx.currentRoundIndex,
		debugInfo: buildUserMessageDebugInfo({
			settings: ctx.settings,
			isPremiumEndpointPreferred: ctx.isPremiumEndpointPreferred,
			isImagePremiumEndpointPreferred: false
		})
	};

	const persisted = await persistMessagesToChat(ctx.chatId, [userMessage]);
	if (!persisted) return undefined;

	ctx.rootUserMessageIndex = persisted.startIndex;
	ctx.rootUserMessageRef = userMessage;
	const userElm = isViewingChat(ctx.chatId) ? await insertMessage(userMessage, persisted.startIndex) : undefined;

	const updatedChat = await getChatForWrite(ctx.chatId);
	if (!updatedChat) return undefined;
	ctx.workingChat = updatedChat;

	if (userElm) {
		hljs.highlightAll();
		helpers.messageContainerScrollToBottom(true);
	}

	return userElm;
}

// ================================================================================
// TURN EXECUTION
// ================================================================================

async function executeParticipantTurn(args: {
	ctx: RpgContext;
	meta: ParticipantMeta;
	participantMeta: ParticipantMeta[];
}): Promise<{ continueLoop: boolean; error?: Error }> {
	const { ctx, meta, participantMeta } = args;
	const { settings, abortController: currentAbortController, currentRoundIndex } = ctx;

	if (currentAbortController?.signal.aborted) {
		return { continueLoop: false };
	}

	const persona = await personalityService.get(meta.id);
	const toneExamplesForSpeaker = Array.isArray((persona as any)?.toneExamples)
		? ((persona as any).toneExamples as unknown[])
				.map((v) => (v ?? "").toString())
				.filter((v) => v.trim().length > 0)
		: [];
	const speakerToneSystemPrompt = buildSpeakerToneExamplesSystemPrompt({
		speakerName: meta.name,
		toneExamples: toneExamplesForSpeaker
	});

	const chatSnapshot = await getChatForWrite(ctx.chatId);
	if (!chatSnapshot) return { continueLoop: false };
	ctx.workingChat = chatSnapshot;

	const history = await buildGroupChatHistory(chatSnapshot, {
		speakerNameById: ctx.speakerNameById,
		userName: ctx.userName
	});

	const useIndependentAction = shouldTriggerIndependentAction(meta.independence);
	const participantsLine = participantMeta.map((p) => `${p.name} (${p.id})`).join(", ");
	const turnInstruction = buildTurnInstruction({ participantsLine, speakerName: meta.name, useIndependentAction });

	const placeholderIndex = chatSnapshot.content.length;
	const placeholderElm = isViewingChat(ctx.chatId)
		? await insertMessage(
				createModelPlaceholderMessage(meta.id, "", currentRoundIndex, settings.model),
				placeholderIndex
			)
		: undefined;
	if (placeholderElm) {
		helpers.messageContainerScrollToBottom(true);
	}

	const provider = providerForModel(settings.model, ctx.isPremiumEndpointPreferred);
	let requestSlug: string | undefined;
	let reply: GenerateReply | undefined;

	try {
		reply = await generate({
			...replySettings(settings),
			provider,
			purpose: "chat",
			chatId: ctx.chatId,
			system: (await getSystemPromptText("rpg")) + ctx.rosterSystemPrompt + speakerToneSystemPrompt,
			history,
			prompt: { text: turnInstruction },
			responseSchema: { name: "group_turn_decision", schema: GROUP_TURN_DECISION_SCHEMA },
			webSearch: ctx.isInternetSearchEnabled,
			signal: currentAbortController.signal,
			onRequestId: (requestId) => {
				requestSlug = requestId;
			},
			onUpdate: async (partial) => {
				reply = partial;
				if (placeholderElm) await renderTurnPreview(placeholderElm, partial, meta.name);
			}
		});
		if (reply.finishReason === "blocked") {
			if (provider === "gemini") showGeminiBlockedToast(reply.blockReason);
			throw new Error(reply.blockReason || "The reply was blocked.");
		}
	} catch (error: any) {
		if (error?.name === "AbortError" || currentAbortController?.signal.aborted) {
			placeholderElm?.remove();
			return { continueLoop: false };
		}

		console.error("Group chat Round generation failed", error);

		const modelMessage: Message = {
			...createModelErrorMessage(meta.id),
			thinking: reply?.reasoning.trim() || undefined,
			roundIndex: currentRoundIndex,
			originModel: ctx.settings.model,
			debugInfo: buildMessageDebugInfo({
				settings: ctx.settings,
				mode: "normal",
				isPremiumEndpointPreferred: ctx.isPremiumEndpointPreferred,
				isImagePremiumEndpointPreferred: false,
				requestSlug
			})
		};
		const persisted = await persistReply(ctx, modelMessage, requestSlug);
		if (!persisted) return { continueLoop: false };
		await replacePlaceholderWithPersistedMessage({
			chatId: ctx.chatId,
			messageIndex: persisted.startIndex,
			message: modelMessage,
			placeholderElm
		});
		return { continueLoop: true };
	}

	const decision = parseGroupTurnDecision(reply.text);

	if (decision.kind === "skip") {
		if (placeholderElm) {
			const skipNotice = document.createElement("div");
			skipNotice.className = "skip-notice";
			// Carry over data attributes so DOM cleanup (e.g. regenerate) can
			// identify and remove this notice by chat index, just like messages.
			if (placeholderElm.dataset.chatIndex) {
				skipNotice.dataset.chatIndex = placeholderElm.dataset.chatIndex;
			}
			if (placeholderElm.dataset.roundIndex) {
				skipNotice.dataset.roundIndex = placeholderElm.dataset.roundIndex;
			}
			const safeName = helpers.getSanitized(meta.name || "Someone");
			const reason = (decision.text ?? "").toString().trim();
			const safeReasonSuffix = reason ? `: ${helpers.getSanitized(reason)}` : "";
			skipNotice.innerHTML = `<span class="material-symbols-outlined">skip_next</span> ${safeName} skipped their turn${safeReasonSuffix}`;
			placeholderElm.replaceWith(skipNotice);
		}

		// Persist a hidden marker so future turn calculation can advance.
		// Without this, a skip isn't represented in chat history, so "Continue" can loop.
		await persistAiSkipTurnMarker({ chatId: ctx.chatId, personaId: meta.id, currentRoundIndex });

		return { continueLoop: true };
	}

	const finalText = stripLeadingSpeakerPrefix(decision.text || "", meta.name);
	const modelMessage: Message = {
		role: "model",
		personalityid: meta.id,
		parts: [{ text: finalText }],
		thinking: reply.reasoning.trim() || undefined,
		roundIndex: currentRoundIndex,
		originModel: ctx.settings.model,
		debugInfo: buildMessageDebugInfo({
			settings: ctx.settings,
			mode: "normal",
			isPremiumEndpointPreferred: ctx.isPremiumEndpointPreferred,
			isImagePremiumEndpointPreferred: false,
			requestSlug
		})
	};
	const persisted = await persistReply(ctx, modelMessage, requestSlug);
	if (!persisted) return { continueLoop: false };
	await replacePlaceholderWithPersistedMessage({
		chatId: ctx.chatId,
		messageIndex: persisted.startIndex,
		message: modelMessage,
		placeholderElm
	});
	return { continueLoop: true };
}

/** Shows what the participant is saying while their structured decision is still streaming in. */
async function renderTurnPreview(
	placeholderElm: HTMLElement,
	reply: GenerateReply,
	speakerName: string
): Promise<void> {
	if (reply.reasoning) {
		const thinkingElm = ensureThinkingUiOnMessageElement(placeholderElm);
		if (thinkingElm) thinkingElm.textContent = reply.reasoning;
	}

	const preview = extractPartialJsonStringProperty(reply.text, "text");
	if (preview === null) return;
	placeholderElm.querySelector(".message-text")?.classList.remove("is-loading");
	const contentElm = placeholderElm.querySelector<HTMLElement>(".message-text .message-text-content");
	if (contentElm) {
		contentElm.innerHTML = await parseMarkdownToHtml(stripLeadingSpeakerPrefix(preview, speakerName));
		helpers.messageContainerScrollToBottom();
	}
}

// ================================================================================
// NARRATOR
// ================================================================================

async function handleNarratorBeforeFirst(ctx: RpgContext): Promise<void> {
	const isFirstTurn = ctx.workingChat.content.every((message) => message.hidden);
	if (isFirstTurn) await narrate(ctx, "before_first");
}

async function handleNarratorInterjection(ctx: RpgContext): Promise<void> {
	const chat = await getChatForWrite(ctx.chatId);
	if (!chat) return;
	ctx.workingChat = chat;
	await narrate(ctx, "interjection");
}

async function handleNarratorAfterRound(ctx: RpgContext): Promise<void> {
	const chat = await getChatForWrite(ctx.chatId);
	if (!chat) return;
	ctx.workingChat = chat;

	const lastInRound = [...chat.content]
		.reverse()
		.find((message) => !message.hidden && message.roundIndex === ctx.currentRoundIndex);
	if (lastInRound?.personalityid === NARRATOR_PERSONALITY_ID) return;
	await narrate(ctx, "after");
}

/** Generates a narrator message for the current round, saves it and shows it. */
async function narrate(ctx: RpgContext, mode: NarratorMode): Promise<void> {
	const history = await buildGroupChatHistory(ctx.workingChat, {
		speakerNameById: ctx.speakerNameById,
		userName: ctx.userName
	});
	let narration = await generateNarration(ctx, mode, history);
	// A round should not end without its narration, so it gets a second try with less to trip over.
	if (!narration && mode === "after" && !ctx.abortController.signal.aborted) {
		narration = await generateNarration(ctx, mode, []);
	}
	if (!narration || ctx.abortController.signal.aborted) return;

	const message: Message = {
		role: "model",
		personalityid: NARRATOR_PERSONALITY_ID,
		parts: [{ text: narration.text }],
		roundIndex: ctx.currentRoundIndex,
		originModel: narration.model,
		debugInfo: buildMessageDebugInfo({
			settings: ctx.settings,
			mode: "normal",
			isPremiumEndpointPreferred: ctx.isPremiumEndpointPreferred,
			isImagePremiumEndpointPreferred: false,
			requestSlug: narration.requestSlug
		})
	};
	const persisted = await persistReply(ctx, message, narration.requestSlug);
	if (!persisted) return;
	if (isViewingChat(ctx.chatId)) {
		await insertMessage(message, persisted.startIndex);
		hljs.highlightAll();
		helpers.messageContainerScrollToBottom(true);
	}
	ctx.workingChat = (await getChatForWrite(ctx.chatId)) ?? ctx.workingChat;
}

/** Returns null when the narrator had nothing to say or failed: the round goes on without it. */
async function generateNarration(
	ctx: RpgContext,
	mode: NarratorMode,
	history: GenerateRequest["history"]
): Promise<{ text: string; model: string; requestSlug?: string } | null> {
	const { settings, isPremiumEndpointPreferred } = ctx;
	const model = isPremiumEndpointPreferred
		? (getPremiumEndpointChatModel(DEFAULT_GEMINI_CHAT_MODEL) ?? DEFAULT_GEMINI_CHAT_MODEL)
		: getPreferredNarratorLocalModel({
				geminiApiKey: settings.geminiApiKey,
				openRouterApiKey: settings.openRouterApiKey
			});
	let requestSlug: string | undefined;

	try {
		const reply = await generate({
			...replySettings(settings),
			provider: providerForModel(model, isPremiumEndpointPreferred),
			model,
			purpose: "chat",
			chatId: ctx.chatId,
			system: `You are a creative narrator for a roleplay.${ctx.rosterSystemPrompt.trim() ? `\n${ctx.rosterSystemPrompt}` : ""}`,
			history,
			prompt: { text: buildNarratorPrompt(mode, ctx.scenarioPrompt, ctx.userName, ctx.allParticipantNames) },
			temperature: 1,
			thinking: { enabled: false, effort: settings.reasoningEffort },
			signal: ctx.abortController.signal,
			onRequestId: (requestId) => {
				requestSlug = requestId;
			}
		});
		const text = reply.text.trim();
		return text ? { text, model, requestSlug } : null;
	} catch (error: any) {
		if (error?.name !== "AbortError") console.error("[Narrator] Generation error:", error);
		return null;
	}
}

function buildNarratorPrompt(
	mode: NarratorMode,
	scenarioPrompt: string,
	userName: string,
	participantNames: string[]
): string {
	const allNames = [userName, ...participantNames].join(", ");

	switch (mode) {
		case "before_first":
			if (scenarioPrompt.trim()) {
				return `<system>You are the narrator. Set the scene and expand on this scenario: "${scenarioPrompt}". Introduce the characters present: ${allNames}. Write in second or third person. Be evocative but concise (2-4 sentences).</system>`;
			}
			return `<system>You are the narrator. A fateful meeting brings together: ${allNames}. Describe the setting where they meet and set the tone for their interaction. Write in second or third person. Be evocative but concise (2-4 sentences).</system>`;
		case "before":
			return `<system>You are the narrator. Provide brief scene narration before the next round of conversation. You may describe the atmosphere, advance time, note environmental changes, or create tension. Be brief (1-3 sentences). Do not speak for the characters.</system>`;
		case "after":
			return `<system>You are the narrator. The characters have just finished speaking. Provide closing narration for this turn: emphasize key moments, create tension, advance the plot, or describe reactions and atmosphere. Be brief (1-3 sentences). Do not speak for the characters.</system>`;
		case "interjection":
			return `<system>You are the narrator. Something unexpected happens! Generate a brief special event: a sudden change in scenery, someone trips or does something by accident, an interruption, a twist, or inject some spice into the scene. Be brief and impactful (1-2 sentences). This should create an interesting moment for the characters to react to.</system>`;
	}
}

// ================================================================================
// HELPERS
// ================================================================================

function shouldTriggerIndependentAction(independence: number): boolean {
	const thresholds: Record<number, number> = { 0: 0.0, 1: 0.15, 2: 0.35, 3: 0.5 };
	const clampedIndependence = Math.max(0, Math.min(3, Math.trunc(independence)));
	const threshold = thresholds[clampedIndependence] ?? 0;
	return Math.random() < threshold;
}

function buildTurnInstruction(args: {
	participantsLine: string;
	speakerName: string;
	useIndependentAction: boolean;
}): string {
	const { participantsLine, speakerName, useIndependentAction } = args;

	if (useIndependentAction) {
		return `<system>You are participating in a turn-based group chat. Participants: ${participantsLine}.
It is now ${speakerName}'s turn to respond.

${speakerName} is feeling independent right now. They should progress the story on their own terms - perhaps start an activity, pursue a personal goal, engage with another character, or do something that doesn't revolve around the user. The user doesn't need to be involved in everything.

If you reply, write ONLY what ${speakerName} would send as a single chat message (no prefixes like "${speakerName}:").
If you choose to skip this turn entirely, set kind to "skip".
</system>`;
	}

	return `<system>You are participating in a turn-based group chat. Participants: ${participantsLine}.
It is now ${speakerName}'s turn to respond.

Respond naturally as ${speakerName}, staying true to their independence level and personality.

If you reply, write ONLY what ${speakerName} would send as a single chat message (no prefixes like "${speakerName}:").
If you choose to skip this turn entirely, set kind to "skip".
</system>`;
}

function dispatchRoundState(args: {
	chatId: string;
	userCompletedTurn: boolean;
	currentRoundIndex: number;
	stoppedForUser: boolean;
	startsNewRound: boolean;
	nextSpeakerId?: string;
}): void {
	const { chatId, currentRoundIndex, stoppedForUser, startsNewRound, nextSpeakerId } = args;
	const isUserTurnNext = stoppedForUser;

	dispatchAppEvent("round-state-changed", {
		chatId,
		isUserTurn: isUserTurnNext,
		currentRoundIndex,
		roundComplete: stoppedForUser,
		nextRoundNumber: startsNewRound ? currentRoundIndex + 1 : currentRoundIndex,
		startsNewRound,
		nextSpeakerId
	});
}

// ================================================================================
// JSON PARSING
// ================================================================================

function parseGroupTurnDecision(rawText: string): GroupTurnDecision {
	try {
		const parsed = JSON.parse(rawText) as Partial<GroupTurnDecision>;
		const kind = parsed.kind;
		if (kind !== "reply" && kind !== "skip") throw new Error("invalid kind");
		return { kind, text: typeof parsed.text === "string" ? parsed.text : null };
	} catch {
		// Continue
	}

	const lastJsonStart = rawText.lastIndexOf('{"kind"');
	if (lastJsonStart > 0) {
		const lastPart = rawText.slice(lastJsonStart);
		let braceCount = 0;
		let endIndex = -1;
		for (let i = 0; i < lastPart.length; i++) {
			if (lastPart[i] === "{") braceCount++;
			else if (lastPart[i] === "}") {
				braceCount--;
				if (braceCount === 0) {
					endIndex = i + 1;
					break;
				}
			}
		}
		if (endIndex > 0) {
			try {
				const lastJson = JSON.parse(lastPart.slice(0, endIndex)) as Partial<GroupTurnDecision>;
				const kind = lastJson.kind;
				if (kind === "reply" || kind === "skip") {
					return { kind, text: typeof lastJson.text === "string" ? lastJson.text : null };
				}
			} catch {
				// Continue
			}
		}
	}

	const extractedText = extractGroupTurnDecisionTextFromPossiblyMalformedJson(rawText);
	if (extractedText !== null) {
		const hasSkipKind = rawText.includes('"kind"') && rawText.includes('"skip"');
		return { kind: hasSkipKind ? "skip" : "reply", text: extractedText };
	}

	return { kind: "reply", text: rawText || "" };
}

function extractPartialJsonStringProperty(raw: string, propertyName: string): string | null {
	const key = `"${propertyName}"`;
	const keyIndex = raw.indexOf(key);
	if (keyIndex < 0) return null;

	let i = keyIndex + key.length;
	while (i < raw.length && raw[i] !== ":") i++;
	if (i >= raw.length) return null;
	i++;

	while (i < raw.length && /\s/.test(raw[i] || "")) i++;
	if (i >= raw.length) return null;

	if (raw.slice(i, i + 4) === "null") return "";
	if (raw[i] !== '"') return null;
	i++;

	let out = "";
	for (; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '"') return out;
		if (ch === "\\") {
			i++;
			if (i >= raw.length) return out;
			const esc = raw[i];
			switch (esc) {
				case '"':
					out += '"';
					break;
				case "\\":
					out += "\\";
					break;
				case "/":
					out += "/";
					break;
				case "b":
					out += "\b";
					break;
				case "f":
					out += "\f";
					break;
				case "n":
					out += "\n";
					break;
				case "r":
					out += "\r";
					break;
				case "t":
					out += "\t";
					break;
				case "u": {
					if (i + 4 < raw.length) {
						const hex = raw.slice(i + 1, i + 5);
						if (/^[0-9a-fA-F]{4}$/.test(hex)) {
							out += String.fromCharCode(parseInt(hex, 16));
							i += 4;
						}
					}
					break;
				}
				default:
					out += esc;
			}
		} else {
			out += ch;
		}
	}
	return out;
}

function extractGroupTurnDecisionTextFromPossiblyMalformedJson(raw: string): string | null {
	const lastJsonStart = raw.lastIndexOf('{"kind"');
	if (lastJsonStart > 0) {
		const lastPart = raw.slice(lastJsonStart);
		const lastText = extractPartialJsonStringProperty(lastPart, "text");
		if (lastText !== null && lastText.length > 0) return lastText;
	}
	return extractPartialJsonStringProperty(raw, "text");
}
