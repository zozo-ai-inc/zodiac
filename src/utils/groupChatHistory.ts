import type { DbChat } from "../types/Chat";
import type { RequestMessage } from "../types/Generate";
import type { Message } from "../types/Message";
import { toRequestMessage } from "./chatHistoryBuilder";
import { NARRATOR_PERSONALITY_ID } from "./personalityMarkers";

/** A group chat's visible messages, each saying who wrote it. */
export async function buildGroupChatHistory(
	chat: DbChat,
	args: { speakerNameById: Map<string, string>; userName: string }
): Promise<RequestMessage[]> {
	const speakerOf = (message: Message): string => {
		if (message.role === "user") return args.userName || "User";
		if (message.personalityid === NARRATOR_PERSONALITY_ID) return "Narrator";
		return args.speakerNameById.get(message.personalityid ?? "") ?? "Unknown";
	};

	const history: RequestMessage[] = [];
	for (const message of chat.content) {
		if (message.hidden) continue;
		const request = await toRequestMessage(message, speakerOf(message));
		if (request) history.push(request);
	}
	return history;
}
