import type { ChatMessage } from "../../src/types/ChatMessage";
import { createMessageId } from "../../src/utils/messageIds";

let lastPosition = 0;

/** Messages come after the ones made before them. */
function makeMessage(role: ChatMessage["role"], text: string, overrides: Partial<ChatMessage>): ChatMessage {
	return {
		id: createMessageId(),
		position: ++lastPosition,
		role,
		content: [{ type: "text", text }],
		...overrides
	};
}

export const makeUserMessage = (text: string, overrides: Partial<ChatMessage> = {}) =>
	makeMessage("user", text, overrides);

export const makeModelMessage = (text: string, overrides: Partial<ChatMessage> = {}) =>
	makeMessage("assistant", text, overrides);
