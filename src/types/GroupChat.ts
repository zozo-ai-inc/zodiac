/**
 * Types for RPG group chat functionality.
 */

import type { DbChat } from "./Chat";
import type { getSettings } from "../services/Settings.service";
import type { Message } from "./Message";

/**
 * Participant persona data used in group chats.
 */
export interface GroupChatParticipantPersona {
	id: string;
	name: string;
	description: string;
	prompt: string;
	aggressiveness?: number;
	sensuality?: number;
	independence?: number;
}

/**
 * Decision made by an AI participant for their turn.
 */
export interface GroupTurnDecision {
	kind: "reply" | "skip";
	text: string | null;
}

/**
 * Narrator generation modes.
 */
export type NarratorMode = "before_first" | "before" | "after" | "interjection";

/**
 * Metadata for a participant in the current turn batch.
 */
export interface ParticipantMeta {
	id: string;
	name: string;
	independence: number;
}

/**
 * Shared context for RPG group chat operations.
 */
export interface RpgContext {
	// Input arguments
	msg: string;
	attachmentFiles: FileList;
	isInternetSearchEnabled: boolean;
	isPremiumEndpointPreferred: boolean;
	skipTurn: boolean;

	// Settings
	settings: ReturnType<typeof getSettings>;

	// Chat state
	chatId: string;
	workingChat: DbChat;
	currentRoundIndex: number;
	rootUserMessageIndex?: number;
	rootUserMessageRef?: Message;

	// Group chat config
	turnOrder: string[];
	scenarioPrompt: string;
	narratorEnabled: boolean;
	participants: string[];

	// Participant data
	participantPersonas: GroupChatParticipantPersona[];
	speakerNameById: Map<string, string>;
	allParticipantNames: string[];

	// User info
	userName: string;

	// System prompts
	rosterSystemPrompt: string;

	// Generation state
	abortController: AbortController;
}
