import * as chatsService from "./Chats.service";
import * as personalityService from "./Personality.service";
import type { Chat, GroupChatConfig, GroupChatDynamicSettings, GroupChatRpgSettings } from "../types/Chat";
import { defaultGuardFromIndependence, normalizeGuardMap } from "../utils/dynamicGroupChatGuards";

function uniq(list: string[]): string[] {
	return Array.from(new Set(list));
}

/** Keeps a group's generated title in step with who is in it, and leaves one the user wrote alone. */
function renameGroup(title: string, names: string[]): string {
	return title.startsWith("Group: ") ? `Group: ${names.join(", ")}`.slice(0, 60) : title;
}

export async function createRpgGroupChat(options: {
	participantIds: string[];
	turnOrder: string[];
	scenarioPrompt?: string;
	narratorEnabled?: boolean;
}): Promise<string | null> {
	const participantIds = uniq(options.participantIds).slice(0, 5);
	if (participantIds.length < 2) {
		return null;
	}

	const turnOrder =
		options.turnOrder.length > 0
			? options.turnOrder.filter((id) => id === "user" || participantIds.includes(id))
			: [...participantIds, "user"];

	// Ensure everyone (including user) is in the final order
	for (const id of participantIds) {
		if (!turnOrder.includes(id)) {
			turnOrder.push(id);
		}
	}
	if (!turnOrder.includes("user")) {
		turnOrder.push("user");
	}

	const rpg: GroupChatRpgSettings = {
		turnOrder,
		scenarioPrompt: options.scenarioPrompt?.trim() || undefined,
		narratorEnabled: !!options.narratorEnabled
	};

	const groupChat: GroupChatConfig = {
		mode: "rpg",
		participantIds,
		rpg
	};

	// Build a simple title based on participants
	const names: string[] = [];
	for (const id of participantIds) {
		const persona = await personalityService.get(id);
		names.push(persona?.name || "Unknown");
	}
	const title = `Group: ${names.join(", ")}`.slice(0, 60) || "New Group Chat";

	const chat: Chat = {
		title,
		timestamp: Date.now(),
		content: [],
		groupChat
	};

	try {
		const id = await chatsService.addChatRecord(chat);
		await chatsService.loadChat(id);
		const chatInput = document.querySelector<HTMLInputElement>(`#chat${id}`);
		if (chatInput) {
			chatInput.checked = true;
		}
		return id;
	} catch (error) {
		console.error("createRpgGroupChat: failed to create group chat", error);
		return null;
	}
}

export async function createDynamicGroupChat(options: {
	participantIds: string[];
	maxMessageGuardById?: Record<string, number>;
	allowPings?: boolean;
}): Promise<string | null> {
	const participantIds = uniq(options.participantIds).slice(0, 5);
	if (participantIds.length < 2) {
		return null;
	}

	const allowPings = !!options.allowPings;

	const personaIndependenceById = new Map<string, number>();
	for (const id of participantIds) {
		const persona = await personalityService.get(id);
		if (persona) {
			personaIndependenceById.set(id, Number((persona as any)?.independence ?? 0));
		}
	}

	const maxMessageGuardById = normalizeGuardMap({
		participantIds,
		existing: options.maxMessageGuardById,
		defaultForId: (id) => defaultGuardFromIndependence(personaIndependenceById.get(id))
	});

	const dynamic: GroupChatDynamicSettings = {
		maxMessageGuardById,
		allowPings
	};

	const groupChat: GroupChatConfig = {
		mode: "dynamic",
		participantIds,
		dynamic
	};

	// Build a simple title based on participants
	const names: string[] = [];
	for (const id of participantIds) {
		const persona = await personalityService.get(id);
		names.push(persona?.name || "Unknown");
	}
	const title = `Group: ${names.join(", ")}`.slice(0, 60) || "New Group Chat";

	const chat: Chat = {
		title,
		timestamp: Date.now(),
		content: [],
		groupChat
	};

	try {
		const id = await chatsService.addChatRecord(chat);
		await chatsService.loadChat(id);
		const chatInput = document.querySelector<HTMLInputElement>(`#chat${id}`);
		if (chatInput) {
			chatInput.checked = true;
		}
		return id;
	} catch (error) {
		console.error("createDynamicGroupChat: failed to create group chat", error);
		return null;
	}
}

export async function updateRpgGroupChat(
	chatId: string,
	options: {
		participantIds: string[];
		turnOrder: string[];
		scenarioPrompt?: string;
		narratorEnabled?: boolean;
	}
): Promise<boolean> {
	const participantIds = uniq(options.participantIds).slice(0, 5);
	if (participantIds.length < 2) {
		return false;
	}

	const turnOrder =
		options.turnOrder.length > 0
			? options.turnOrder.filter((id) => id === "user" || participantIds.includes(id))
			: [...participantIds, "user"];

	for (const id of participantIds) {
		if (!turnOrder.includes(id)) {
			turnOrder.push(id);
		}
	}
	if (!turnOrder.includes("user")) {
		turnOrder.push("user");
	}

	const rpg: GroupChatRpgSettings = {
		turnOrder,
		scenarioPrompt: options.scenarioPrompt?.trim() || undefined,
		narratorEnabled: !!options.narratorEnabled
	};
	const names: string[] = [];
	for (const id of participantIds) {
		const persona = await personalityService.get(id);
		names.push(persona?.name || "Unknown");
	}

	const chat = await chatsService.getChatById(chatId);
	if (!chat?.groupChat) {
		return false;
	}
	await chatsService.changeChat(chatId, {
		details: {
			groupChat: { ...chat.groupChat, participantIds, rpg },
			title: renameGroup(chat.title, names)
		}
	});

	// If this is the current chat, reload it to reflect changes in UI
	const currentId = chatsService.getCurrentChatId();
	if (currentId === chatId) {
		await chatsService.loadChat(chatId);
	} else {
		// Just refresh the sidebar entry
		await chatsService.refreshChatListAfterActivity();
	}

	return true;
}

export async function updateDynamicGroupChat(
	chatId: string,
	options: {
		participantIds: string[];
		maxMessageGuardById?: Record<string, number>;
		allowPings?: boolean;
	}
): Promise<boolean> {
	const participantIds = uniq(options.participantIds).slice(0, 5);
	if (participantIds.length < 2) {
		return false;
	}

	const allowPings = !!options.allowPings;

	const existingChat = await chatsService.getChatById(chatId);
	if (!existingChat || !existingChat.groupChat) {
		return false;
	}

	const personaIndependenceById = new Map<string, number>();
	for (const id of participantIds) {
		const persona = await personalityService.get(id);
		if (persona) {
			personaIndependenceById.set(id, Number((persona as any)?.independence ?? 0));
		}
	}

	const maxMessageGuardById = normalizeGuardMap({
		participantIds,
		existing: options.maxMessageGuardById ?? existingChat.groupChat.dynamic?.maxMessageGuardById,
		legacyFallback: existingChat.groupChat.dynamic?.maxMessageGuard,
		defaultForId: (id) => defaultGuardFromIndependence(personaIndependenceById.get(id))
	});
	const names: string[] = [];
	for (const id of participantIds) {
		const persona = await personalityService.get(id);
		names.push(persona?.name || "Unknown");
	}

	await chatsService.changeChat(chatId, {
		details: {
			groupChat: { ...existingChat.groupChat, participantIds, dynamic: { maxMessageGuardById, allowPings } },
			title: renameGroup(existingChat.title, names)
		}
	});

	// If this is the current chat, reload it to reflect changes in UI
	const currentId = chatsService.getCurrentChatId();
	if (currentId === chatId) {
		await chatsService.loadChat(chatId);
	} else {
		await chatsService.refreshChatListAfterActivity();
	}

	return true;
}
