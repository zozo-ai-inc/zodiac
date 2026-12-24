/**
 * Dynamic Group Chat implementation.
 *
 * Participants respond probabilistically (based on independence) and may @ping
 * each other using @<uuid> when enabled.
 *
 * This module intentionally does NOT stream responses.
 */

import hljs from "highlight.js";

import type { Message } from "../types/Message";
import type { DbChat } from "../types/Chat";
import type { DbPersonality } from "../types/Personality";
import { resolveGuardForPersona } from "../utils/dynamicGroupChatGuards";

import * as settingsService from "./Settings.service";
import * as personalityService from "./Personality.service";
import * as chatsService from "./Chats.service";
import * as helpers from "../utils/helpers";
import { generate, providerForModel, replySettings } from "./Generate.service";
import { getUserProfile } from "./Supabase.service";
import { warn } from "./Toast.service";

import {
	addRequestSlug,
	buildMessageDebugInfo,
	buildUserMessageDebugInfo,
	createReplyMessage,
	getSystemPromptText,
	insertMessage,
	showGeminiBlockedToast,
	withRequestSlugsOf
} from "./Message.service";

import { buildDynamicGroupChatRosterSystemPrompt, buildSpeakerToneExamplesSystemPrompt } from "../utils/chatHistory";
import { buildGroupChatHistory } from "../utils/groupChatHistory";
import { extractMentionedParticipantIds } from "../utils/mentions";
import * as typingService from "./GroupChatTyping.service";

export interface DynamicInputArgs {
	msg: string;
	attachmentFiles: FileList;
	isInternetSearchEnabled: boolean;
	isPremiumEndpointPreferred: boolean;
}

type ChatId = string;

/** The user message a wave of replies answers, which collects their request ids. */
type RootUserMessage = { index: number; message: Message };

const inFlightByChatId = new Map<ChatId, Set<string>>();
const countSinceUserByChatId = new Map<ChatId, Map<string, number>>();

function getInFlight(chatId: ChatId): Set<string> {
	let set = inFlightByChatId.get(chatId);
	if (!set) {
		set = new Set();
		inFlightByChatId.set(chatId, set);
	}
	return set;
}

function getCounts(chatId: ChatId): Map<string, number> {
	let map = countSinceUserByChatId.get(chatId);
	if (!map) {
		map = new Map();
		countSinceUserByChatId.set(chatId, map);
	}
	return map;
}

function resetCountsForChat(chatId: ChatId): void {
	countSinceUserByChatId.set(chatId, new Map());
}

function incrementPersonaCount(chatId: ChatId, personaId: string): number {
	const counts = getCounts(chatId);
	const next = (counts.get(personaId) ?? 0) + 1;
	counts.set(personaId, next);
	return next;
}

function getPersonaCount(chatId: ChatId, personaId: string): number {
	return getCounts(chatId).get(personaId) ?? 0;
}

function shouldRespondGivenIndependence(independence: number): boolean {
	const clamped = Math.max(0, Math.min(3, Math.trunc(independence)));
	const chanceByInd: Record<number, number> = { 0: 0.9, 1: 0.7, 2: 0.5, 3: 0.3 };
	const chance = chanceByInd[clamped] ?? 0.5;
	const roll = Math.random();
	const decision = roll < chance;
	return decision;
}

async function appendMessageToChat(args: {
	chatId: ChatId;
	message: Message;
	rootUserMessage?: RootUserMessage;
}): Promise<{ index: number; chat: DbChat } | null> {
	const { chatId, message, rootUserMessage: root } = args;
	return (
		(await chatsService.mutateChat(chatId, (chat) => {
			const index = chat.content.length;
			chat.content.push(message);
			const stored = root && chat.content[root.index];
			if (stored) chat.content[root.index] = withRequestSlugsOf(root.message, root.index).change(stored);
			chat.lastModified = new Date();
			return { index, chat: structuredClone(chat) };
		})) ?? null
	);
}

async function refreshAfterActivity(chatId: ChatId): Promise<void> {
	const current = chatsService.getCurrentChatId();
	if (current === chatId) {
		// Keep UI in sync with any derived sidebar values
		await chatsService.refreshChatListAfterActivity();
	} else {
		await chatsService.refreshChatListAfterActivity();
	}
}

async function insertIfCurrent(chatId: ChatId, message: Message, index: number): Promise<HTMLElement | null> {
	const current = chatsService.getCurrentChatId();
	if (current !== chatId) {
		return null;
	}

	const elm = await insertMessage(message, index);
	hljs.highlightAll();
	helpers.messageContainerScrollToBottom(true);
	return elm;
}

async function loadDynamicContext(args: { chatId: ChatId }): Promise<{
	chat: DbChat;
	participants: string[];
	maxMessageGuardById: Record<string, number> | undefined;
	allowPings: boolean;
	participantPersonas: DbPersonality[];
	speakerNameById: Map<string, string>;
	userName: string;
	rosterSystemPrompt: string;
	pingOnly: boolean;
} | null> {
	const chat = await chatsService.getChatById(args.chatId);
	if (!chat || chat.groupChat?.mode !== "dynamic") {
		return null;
	}

	const participants: string[] = Array.isArray(chat.groupChat.participantIds)
		? chat.groupChat.participantIds.map((v: string) => String(v))
		: [];

	const maxMessageGuardById = chat.groupChat.dynamic?.maxMessageGuardById;
	const globalSettings = settingsService.getSettings();
	const allowPings = true;
	const aiPingsEnabled = globalSettings.allowPersonaPinging;
	const pingOnly = !!globalSettings.dynamicGroupChatPingOnly;

	const participantPersonas: DbPersonality[] = [];
	const speakerNameById = new Map<string, string>();
	for (const id of participants) {
		const persona = await personalityService.get(id);
		const resolved = (persona || personalityService.getDefault()) as DbPersonality;
		participantPersonas.push(resolved);
		speakerNameById.set(String(id), String(resolved.name || "Unknown"));
	}

	let userName = "User";
	try {
		const profile = await getUserProfile();
		if (profile?.preferredName) {
			userName = profile.preferredName.toString();
		}
	} catch {
		// BYOK/Local mode throws when trying to fetch profile
	}

	const rosterSystemPrompt = buildDynamicGroupChatRosterSystemPrompt({
		participantPersonas,
		userName,
		allowPings: aiPingsEnabled
	});

	return {
		chat,
		participants,
		maxMessageGuardById,
		allowPings,
		participantPersonas,
		speakerNameById,
		userName,
		rosterSystemPrompt,
		pingOnly
	};
}

async function triggerResponses(args: {
	chatId: ChatId;
	senderId: "user" | string;
	rootUserMessage: RootUserMessage;
	triggeringText: string;
	isPremiumEndpointPreferred: boolean;
	isInternetSearchEnabled: boolean;
	allowCascade?: boolean;
}): Promise<void> {
	const ctx = await loadDynamicContext({
		chatId: args.chatId
	});
	if (!ctx) return;

	const {
		chat,
		participants,
		maxMessageGuardById,
		allowPings,
		participantPersonas,
		speakerNameById,
		userName,
		rosterSystemPrompt,
		pingOnly
	} = ctx;

	const forcedIds = allowPings ? extractMentionedParticipantIds(args.triggeringText, participants) : [];
	const shouldRestrictToForced = pingOnly && forcedIds.length > 0;
	const allowCascadeForWave = (args.allowCascade ?? true) && !shouldRestrictToForced;

	const selected: DbPersonality[] = [];
	const inFlight = getInFlight(args.chatId);

	for (const persona of participantPersonas) {
		const personaId = String(persona.id);
		if (personaId === args.senderId) continue;
		if (!participants.includes(personaId)) continue;
		if (inFlight.has(personaId)) continue;

		const guard = resolveGuardForPersona(chat.groupChat?.dynamic ?? { maxMessageGuardById }, personaId);

		const count = getPersonaCount(args.chatId, personaId);
		if (count >= guard) continue;

		const isForced = forcedIds.includes(personaId);
		if (shouldRestrictToForced && !isForced) {
			continue;
		}
		const independence = Math.max(0, Math.min(3, Math.trunc(Number((persona as any)?.independence ?? 0))));
		if (!isForced) {
			if (!shouldRespondGivenIndependence(independence)) {
				continue;
			}
		}

		selected.push(persona);
	}

	for (const persona of selected) {
		void respondAsPersona({
			chatId: args.chatId,
			persona,
			participants,
			speakerNameById,
			userName,
			rosterSystemPrompt,
			rootUserMessage: args.rootUserMessage,
			isPremiumEndpointPreferred: args.isPremiumEndpointPreferred,
			isInternetSearchEnabled: args.isInternetSearchEnabled,
			allowCascade: allowCascadeForWave
		}).catch((err) => {
			console.error("DynamicGroupChat: persona response failed", err);
		});
	}
}

async function respondAsPersona(args: {
	chatId: ChatId;
	persona: DbPersonality;
	participants: string[];
	speakerNameById: Map<string, string>;
	userName: string;
	rosterSystemPrompt: string;
	rootUserMessage: RootUserMessage;
	isPremiumEndpointPreferred: boolean;
	isInternetSearchEnabled: boolean;
	allowCascade: boolean;
}): Promise<void> {
	const personaId = String(args.persona.id);

	// If we successfully persisted a response, trigger a follow-up wave after
	// we clear in-flight state. This avoids a race where the next wave is
	// evaluated while the just-finished persona is still marked in-flight.
	let cascadeText: string | null = null;

	const inFlight = getInFlight(args.chatId);
	if (inFlight.has(personaId)) return;

	inFlight.add(personaId);
	typingService.startTyping(args.chatId, personaId);

	try {
		const settings = settingsService.getSettings();

		const freshChat = await chatsService.getChatById(args.chatId);
		if (!freshChat) return;

		const history = await buildGroupChatHistory(freshChat, {
			speakerNameById: args.speakerNameById,
			userName: args.userName
		});

		const speakerName = args.speakerNameById.get(personaId) ?? args.persona.name ?? "Unknown";
		const tonePrompt = buildSpeakerToneExamplesSystemPrompt({
			speakerName: String(speakerName),
			toneExamples: Array.isArray(args.persona.toneExamples) ? args.persona.toneExamples : []
		});

		const system = (await getSystemPromptText("dynamic")) + args.rosterSystemPrompt + tonePrompt;

		const instruction =
			`<system>You are participating in a dynamic group chat.\n` +
			`Reply naturally as ${speakerName}.\n` +
			`Write ONLY the message content (no speaker prefix like \"${speakerName}:\").\n` +
			`</system>`;

		const provider = providerForModel(settings.model, args.isPremiumEndpointPreferred);
		let requestSlug: string | undefined;
		const reply = await generate({
			...replySettings(settings),
			provider,
			purpose: "chat",
			chatId: args.chatId,
			system,
			history,
			prompt: { text: instruction },
			webSearch: args.isInternetSearchEnabled,
			stream: false,
			onRequestId: (requestId) => {
				requestSlug = requestId;
			}
		});
		if (reply.finishReason === "blocked" && provider === "gemini") showGeminiBlockedToast(reply.blockReason);

		const text = reply.text.trim();
		if (!text) {
			return;
		}

		const modelMessage = createReplyMessage(reply, {
			personalityid: personaId,
			originModel: settings.model,
			debugInfo: buildMessageDebugInfo({
				settings,
				mode: "normal",
				isPremiumEndpointPreferred: args.isPremiumEndpointPreferred,
				isImagePremiumEndpointPreferred: false,
				requestSlug,
				requestSlugs: requestSlug ? [requestSlug] : undefined
			})
		});

		addRequestSlug(args.rootUserMessage.message, requestSlug);
		const appended = await appendMessageToChat({
			chatId: args.chatId,
			message: modelMessage,
			rootUserMessage: args.rootUserMessage
		});
		if (!appended) return;
		await insertIfCurrent(args.chatId, modelMessage, appended.index);
		await refreshAfterActivity(args.chatId);

		incrementPersonaCount(args.chatId, personaId);

		cascadeText = text;
	} finally {
		typingService.stopTyping(args.chatId, personaId);
		getInFlight(args.chatId).delete(personaId);
	}

	if (cascadeText && args.allowCascade) {
		void triggerResponses({
			chatId: args.chatId,
			senderId: personaId,
			rootUserMessage: args.rootUserMessage,
			triggeringText: cascadeText,
			isPremiumEndpointPreferred: args.isPremiumEndpointPreferred,
			isInternetSearchEnabled: args.isInternetSearchEnabled,
			allowCascade: true
		});
	}
}

export async function sendGroupChatDynamic(args: DynamicInputArgs): Promise<HTMLElement | undefined> {
	const currentChat = await chatsService.getCurrentChat();
	if (!currentChat || currentChat.groupChat?.mode !== "dynamic") {
		return;
	}

	const chatId = (currentChat as any).id as string;
	if (!chatId) {
		return;
	}

	const trimmed = (args.msg ?? "").toString();
	const hasFiles = (args.attachmentFiles?.length ?? 0) > 0;
	if (trimmed.trim().length === 0 && !hasFiles) {
		return;
	}

	// Reset per-persona counters on user interaction.
	resetCountsForChat(chatId);

	const userMessage: Message = {
		role: "user",
		parts: [{ text: trimmed, attachments: args.attachmentFiles }],
		debugInfo: buildUserMessageDebugInfo({
			settings: settingsService.getSettings(),
			isPremiumEndpointPreferred: args.isPremiumEndpointPreferred,
			isImagePremiumEndpointPreferred: false
		})
	};
	const appended = await appendMessageToChat({ chatId, message: userMessage });
	if (!appended) {
		warn({ title: "Error", text: "Unable to append user message." });
		return;
	}

	const userElm = await insertIfCurrent(chatId, userMessage, appended.index);
	await refreshAfterActivity(chatId);

	// Trigger initial response wave.
	void triggerResponses({
		chatId,
		senderId: "user",
		rootUserMessage: { index: appended.index, message: userMessage },
		triggeringText: trimmed,
		isPremiumEndpointPreferred: args.isPremiumEndpointPreferred,
		isInternetSearchEnabled: args.isInternetSearchEnabled
	});

	return userElm ?? undefined;
}
