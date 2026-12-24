/**
 * Hidden messages that note something about a chat: which persona speaks from here on, or that a turn was skipped.
 */

import type { ChatMessage } from "../types/ChatMessage";
import type { RequestMessage } from "../types/Generate";
import type { DbPersonality } from "../types/Personality";
import { TONE_QUESTIONS } from "../constants/ToneQuestions";
import { messageText, withPosition, type NewMessage } from "./messageContent";
import { positionAfter, positionBetween } from "./messageIds";

export const PERSONALITY_MARKER_PREFIX = "__personality_marker__|";
const USER_SKIP_TURN_TEXT = "__user_skip_turn__";
const AI_SKIP_TURN_TEXT = "__ai_skip_turn__";

/**
 * Special personality ID for the narrator in RPG group chats.
 */
export const NARRATOR_PERSONALITY_ID = "__narrator__";

export function createPersonalityMarkerMessage(personalityId: string): NewMessage {
	const text = `${PERSONALITY_MARKER_PREFIX}${personalityId}|${new Date().toISOString()}`;
	return { role: "assistant", content: [{ type: "text", text }], personalityid: personalityId, hidden: true };
}

/** The persona a marker introduces, or undefined for any other message. */
export function getMarkedPersonalityId(message: ChatMessage): string | undefined {
	const text = message.hidden ? messageText(message) : "";
	if (!text.startsWith(PERSONALITY_MARKER_PREFIX)) return undefined;
	return text.slice(PERSONALITY_MARKER_PREFIX.length).split("|")[0] || undefined;
}

/** A skipped turn of the user, or of the given participant. */
export function createSkipTurnMarker(roundIndex: number, personalityId?: string): NewMessage {
	return {
		role: personalityId ? "assistant" : "user",
		content: [{ type: "text", text: personalityId ? AI_SKIP_TURN_TEXT : USER_SKIP_TURN_TEXT }],
		...(personalityId ? { personalityid: personalityId } : {}),
		hidden: true,
		roundIndex
	};
}

export function isUserSkipTurnMarker(message: ChatMessage): boolean {
	return !!message.hidden && message.role === "user" && messageText(message) === USER_SKIP_TURN_TEXT;
}

export function isAiSkipTurnMarker(message: ChatMessage): boolean {
	return !!message.hidden && message.role === "assistant" && messageText(message) === AI_SKIP_TURN_TEXT;
}

export const isSkipTurnMarker = (message: ChatMessage) => isUserSkipTurnMarker(message) || isAiSkipTurnMarker(message);

/** How personas were introduced before markers: their instructions, stored as hidden messages. */
export function isLegacyPersonalityIntro(message: ChatMessage): boolean {
	return !!message.hidden && message.role === "user" && messageText(message).includes("<system>Personality Name:");
}

/** The markers at the end of a chat, which introduce a persona that has not said anything. */
export function getTrailingMarkers(messages: ChatMessage[]): ChatMessage[] {
	const lastOther = messages.findLastIndex((message) => !getMarkedPersonalityId(message));
	return messages.slice(lastOther + 1);
}

/**
 * Makes every persona in a chat introduced by a marker, the selected one included. Returns the messages as they should
 * be, with what has to be saved to get there.
 */
export function planPersonalityMarkers(
	messages: ChatMessage[],
	selectedPersonalityId: string
): { messages: ChatMessage[]; add: ChatMessage[]; remove: string[] } {
	const result: ChatMessage[] = [];
	const add: ChatMessage[] = [];
	const remove: string[] = [];
	const insertMarker = (index: number, personalityId: string, after?: ChatMessage) => {
		const position = positionBetween(result[index - 1]?.position, (result[index] ?? after)?.position);
		const marker = withPosition(createPersonalityMarkerMessage(personalityId), position);
		result.splice(index, 0, marker);
		add.push(marker);
	};

	let activePersonalityId: string | undefined;
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];

		if (isLegacyPersonalityIntro(message)) {
			let end = index + 1;
			while (end < messages.length && messages[end].hidden && !getMarkedPersonalityId(messages[end])) end++;
			const intro = messages.slice(index, end);
			const personalityId = [...intro, ...messages.slice(end, end + 1)].find(
				(one) => one.personalityid
			)?.personalityid;
			if (personalityId) {
				remove.push(...intro.map((one) => one.id));
				insertMarker(result.length, personalityId, messages[end]);
				activePersonalityId = personalityId;
			} else {
				result.push(...intro);
			}
			index = end - 1;
			continue;
		}

		const marked = getMarkedPersonalityId(message);
		if (marked) activePersonalityId = marked;
		else if (!message.hidden && message.personalityid && message.personalityid !== activePersonalityId) {
			// The persona was introduced before the user's message that it answers.
			const previous = result.findLastIndex((one) => !one.hidden || !!getMarkedPersonalityId(one));
			const answersUser = previous >= 0 && !result[previous].hidden && result[previous].role === "user";
			insertMarker(answersUser ? previous : result.length, message.personalityid, message);
			activePersonalityId = message.personalityid;
		}
		result.push(message);
	}

	if (!result.some((message) => getMarkedPersonalityId(message) === selectedPersonalityId)) {
		const marker = withPosition(
			createPersonalityMarkerMessage(selectedPersonalityId),
			positionAfter(result.at(-1)?.position)
		);
		result.push(marker);
		add.push(marker);
	}
	return { messages: result, add, remove };
}

/**
 * The conversation that teaches a model its persona, sent at the persona's marker in the chat.
 */
export function buildPersonalityInstructionMessages(personality: DbPersonality): RequestMessage[] {
	const messages: RequestMessage[] = [];
	const exchange = (user: string, assistant: string) => {
		messages.push(
			{ role: "user", content: [{ type: "text", text: user }] },
			{ role: "assistant", content: [{ type: "text", text: assistant }] }
		);
	};

	exchange(
		`<system>Personality Name: ${personality.name}\nPersonality Description: ${personality.description}\nPersonality Prompt: ${personality.prompt}\nYour level of aggression is ${personality.aggressiveness} out of 3. Your sensuality is ${personality.sensuality} out of 3.</system>`,
		`Very well, from now on, I will be acting as the personality you have chosen. I'm ${personality.name}, and will continue this chat as your desired personality.`
	);

	const toneExamples = personality.toneExamples ?? [];
	if (toneExamples.length === 0) return messages;

	exchange(
		`<system>We are gonna establish some examples of how this personality would talk/speak. I will ask you questions, and you will respond in character as '${personality.name}'.</system>`,
		`Understood. I am ready to respond as '${personality.name}'. Please proceed with your questions.`
	);
	toneExamples.slice(0, TONE_QUESTIONS.length).forEach((toneExample, index) => {
		exchange(TONE_QUESTIONS[index] ?? "Give me an example on how this personality would talk/speak.", toneExample);
	});
	exchange(
		`<system>End of examples. From now on, continue responding as ${personality.name}, using the tone and style established in the examples above. Do NOT ever stray from the writing style you've established above. Respond with 'OK' if all is understood and ready to proceed.</system>`,
		"OK"
	);
	return messages;
}
