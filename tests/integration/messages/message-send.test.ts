import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Db } from "../../../src/services/Db.service";
import type { Chat, GroupChatConfig } from "../../../src/types/Chat";
import type { Personality } from "../../../src/types/Personality";
import { PRO_MESSAGE_CHARACTER_LIMIT } from "../../../src/utils/payloadLimits";
import { makeChat } from "../../fixtures/chats";
import { makeModelMessage, makeUserMessage } from "../../fixtures/messages";
import { waitForCondition } from "../../helpers/async";
import { resetIndexedDb } from "../../helpers/db";
import { bootstrapAppDom } from "../../helpers/dom";
import { MockDataTransfer, makeEmptyFileList, makeFileList } from "../../helpers/files";

type MockOpenRouterResult = {
	text: string;
	/** Runs while the reply is in flight, before it resolves or fails. */
	whileInFlight?: () => void | Promise<void>;
	error?: Error;
	thinking?: string;
	finishReason?: string;
	image?: { mimeType: string; base64: string };
};

type MockSettings = {
	apiKey: string;
	geminiApiKey: string;
	openRouterApiKey: string;
	maxTokens: string;
	temperature: string;
	model: string;
	imageModel: string;
	streamResponses: boolean;
	enableThinking: boolean;
	reasoningEffort: string;
	safetySettings: unknown[];
	rpgGroupChatsProgressAutomatically: boolean;
	allowPersonaPinging: boolean;
	dynamicGroupChatPingOnly: boolean;
	autoscroll: boolean;
};

const testState = vi.hoisted(() => ({
	personas: new Map<string, Personality>(),
	openRouterResults: [] as MockOpenRouterResult[],
	googleGenerateContent: vi.fn(),
	googleChatsCreate: vi.fn(),
	settings: {
		apiKey: "",
		geminiApiKey: "",
		openRouterApiKey: "test-openrouter-key",
		maxTokens: "256",
		temperature: "50",
		model: "openai/gpt-5.4",
		imageModel: "illustrious",
		streamResponses: false,
		enableThinking: false,
		reasoningEffort: "high",
		safetySettings: [],
		rpgGroupChatsProgressAutomatically: true,
		allowPersonaPinging: true,
		dynamicGroupChatPingOnly: false,
		autoscroll: true
	} as MockSettings
}));

vi.mock("@google/genai", () => ({
	GoogleGenAI: class {
		models = { generateContent: testState.googleGenerateContent };
		chats = { create: testState.googleChatsCreate };
	},
	createPartFromUri: vi.fn(),
	BlockedReason: { PROHIBITED_CONTENT: "PROHIBITED_CONTENT" },
	FinishReason: { PROHIBITED_CONTENT: "PROHIBITED_CONTENT", OTHER: "OTHER" }
}));

const defaultPersona: Personality = {
	name: "zodiac",
	image: "https://example.com/default-persona.png",
	description: "Default persona",
	prompt: "Be helpful.",
	aggressiveness: 0,
	sensuality: 0,
	independence: 0,
	nsfw: false,
	internetEnabled: false,
	roleplayEnabled: false,
	toneExamples: [],
	tags: [],
	category: "assistant"
};

vi.mock("highlight.js", () => ({
	default: {
		highlightAll: vi.fn()
	}
}));

vi.mock("../../../src/services/Settings.service", () => ({
	getSettings: vi.fn(() => testState.settings),
	getSystemPrompt: vi.fn(async () => ({ parts: [{ text: "" }] }))
}));

vi.mock("../../../src/services/Personality.service", () => ({
	get: vi.fn(async (id: string) => ({
		id,
		...(testState.personas.get(id) ?? defaultPersona)
	})),
	getDefault: vi.fn(() => defaultPersona)
}));

vi.mock("../../../src/services/Supabase.service", () => ({
	SUPABASE_URL: "https://example.supabase.co",
	PRO_REQUEST_ENDPOINT: "https://example.supabase.co/functions/v1/handle-pro-request-x",
	getAuthHeaders: vi.fn(async () => ({})),
	getUserSubscription: vi.fn(async () => null),
	getSubscriptionTier: vi.fn(async () => "free"),
	isImageGenerationAvailable: vi.fn(async () => ({ type: "none" })),
	getUserProfile: vi.fn(async () => ({ preferredName: "Tester" })),
	refreshImageGenerationRecord: vi.fn()
}));

vi.mock("../../../src/services/Sync.service", () => ({
	isOnlineSyncEnabled: vi.fn(() => false),
	isSyncActive: vi.fn(() => false),
	isChatSnapshotFullyHydrated: vi.fn(() => true),
	fetchAllSyncedChatMessages: vi.fn(async () => [])
}));

vi.mock("../../../src/services/Toast.service", () => ({
	info: vi.fn(),
	warn: vi.fn(),
	danger: vi.fn()
}));

vi.mock("../../../src/services/Overlay.service", () => ({
	showMessageDebugModal: vi.fn()
}));

vi.mock("../../../src/services/Parser.service", () => ({
	parseMarkdownToHtml: vi.fn(async (text: string) => text),
	parseHtmlToMarkdown: vi.fn((text: string) => text)
}));

vi.mock("../../../src/services/OpenRouter.service", () => ({
	buildOpenRouterRequest: vi.fn((request: unknown) => request),
	buildOpenRouterRequestMessages: vi.fn(async () => []),
	requestOpenRouterCompletion: vi.fn(
		async (args: {
			onText?: (payload: { text: string }) => void | Promise<void>;
			onThinking?: (payload: { thinking: string }) => void | Promise<void>;
			onImage?: (payload: { mimeType: string; base64: string }) => void | Promise<void>;
		}) => {
			const next = testState.openRouterResults.shift();
			if (!next) {
				throw new Error("No queued OpenRouter response available for test");
			}
			await next.whileInFlight?.();
			if (next.error) {
				throw next.error;
			}

			if (next.thinking && args.onThinking) {
				await args.onThinking({ thinking: next.thinking });
			}
			if (args.onText) {
				await args.onText({ text: next.text });
			}
			if (next.image && args.onImage) {
				await args.onImage(next.image);
			}

			return {
				text: next.text,
				thinking: next.thinking ?? "",
				finishReason: next.finishReason,
				images: next.image ? [next.image] : []
			};
		}
	)
}));

vi.mock("../../../src/services/Lora.service", () => ({
	getLoraState: vi.fn(() => [])
}));

vi.mock("../../../src/components/static/ImageButton.component", () => ({
	isImageModeActive: vi.fn(() => false)
}));

vi.mock("../../../src/components/static/ImageEditButton.component", () => ({
	isImageEditingActive: vi.fn(() => false)
}));

vi.mock("../../../src/components/static/AttachmentPreview.component", () => ({
	clearAttachmentPreviews: vi.fn()
}));

vi.mock("../../../src/components/static/ChatInput.component", () => ({
	getCurrentHistoryImageDataUri: vi.fn(() => null)
}));

vi.mock("../../../src/components/static/ApiKeyInput.component", () => ({
	hasGeminiApiKey: vi.fn(() => false),
	hasOpenRouterApiKey: vi.fn(() => false),
	shouldPreferPremiumEndpoint: vi.fn(() => false),
	shouldPreferPremiumImageEndpoint: vi.fn(() => true)
}));

vi.mock("../../../src/components/static/ImageEditModelSelector.component", () => ({
	getSelectedEditingModel: vi.fn(() => "qwen")
}));

vi.mock("../../../src/services/GroupChatTyping.service", () => ({
	startTyping: vi.fn(),
	stopTyping: vi.fn()
}));

vi.mock("../../../src/utils/helpers", () => ({
	messageContainerScrollToBottom: vi.fn(),
	hideElement: vi.fn(),
	showElement: vi.fn(),
	getDecoded: vi.fn(async (value: string) => value),
	getSanitized: vi.fn((value: string) => value),
	confirmDialogDanger: vi.fn(async () => true),
	arrayBufferToBase64: vi.fn(async () => "mock-b64")
}));

vi.mock("../../../src/utils/blobResolver", () => ({
	resolveThoughtSignature: vi.fn(async (part: { thoughtSignature?: string }) => part.thoughtSignature),
	resolveAttachmentFile: vi.fn(),
	resolveGeneratedImageSrc: vi.fn()
}));

vi.mock("../../../src/utils/personalityMarkers", () => ({
	PERSONALITY_MARKER_PREFIX: "__persona_marker__:",
	NARRATOR_PERSONALITY_ID: "__narrator__",
	createPersonalityMarkerMessage: vi.fn((personalityId: string) => ({
		role: "model",
		hidden: true,
		personalityid: personalityId,
		parts: [{ text: `__persona_marker__:${personalityId}` }]
	})),
	isPersonalityMarker: vi.fn((message: { parts?: Array<{ text?: string }> }) =>
		(message.parts?.[0]?.text ?? "").startsWith("__persona_marker__:")
	),
	getPersonalityMarkerInfo: vi.fn((message: { parts?: Array<{ text?: string }> }) => {
		const text = message.parts?.[0]?.text ?? "";
		if (!text.startsWith("__persona_marker__:")) return null;
		return { personalityId: text.slice("__persona_marker__:".length) };
	}),
	isLegacyPersonalityIntro: vi.fn(() => false),
	pruneTrailingPersonalityMarkers: vi.fn(),
	buildPersonalityInstructionMessages: vi.fn(() => [])
}));

vi.mock("../../../src/utils/chatHistoryBuilder", () => ({
	findLastGeneratedImageIndex: vi.fn(() => -1),
	findLastAttachmentIndex: vi.fn(() => -1),
	processAttachmentsToParts: vi.fn(async () => []),
	processGeneratedImagesToParts: vi.fn(async () => []),
	renderGroundingToShadowDom: vi.fn((element: HTMLElement, content: string) => {
		element.innerHTML = content;
	}),
	ensureThinkingUi: vi.fn((messageElement: HTMLElement) => {
		let content = messageElement.querySelector<HTMLDivElement>(".thinking-content");
		if (!content) {
			const wrapper = document.createElement("div");
			wrapper.className = "message-thinking";
			const button = document.createElement("button");
			button.className = "thinking-toggle";
			button.textContent = "Show reasoning";
			content = document.createElement("div");
			content.className = "thinking-content";
			wrapper.append(button, content);
			messageElement.append(wrapper);
		}
		return content;
	}),
	createThinkingUiElements: vi.fn(() => {
		const wrapper = document.createElement("div");
		wrapper.className = "message-thinking";
		const button = document.createElement("button");
		button.className = "thinking-toggle";
		button.textContent = "Show reasoning";
		const content = document.createElement("div");
		content.className = "thinking-content";
		wrapper.append(button, content);
		return { wrapper, content };
	}),
	createErrorMessage: vi.fn((kind: string, personalityId: string) => ({
		role: "model",
		personalityid: personalityId,
		parts: [{ text: `Error: ${kind}` }]
	})),
	UNRESTRICTED_SAFETY_SETTINGS: [],
	extractTextAndThinkingFromResponse: vi.fn(() => ({ text: "", thinking: "" }))
}));

vi.mock("../../../src/utils/groupChatHistory", () => ({
	constructGeminiChatHistoryForGroupChat: vi.fn(async () => ({ history: [], pinnedHistoryIndices: [] }))
}));

vi.mock("../../../src/utils/chatHistory", () => ({
	buildGroupChatRosterSystemPrompt: vi.fn(() => ""),
	buildDynamicGroupChatRosterSystemPrompt: vi.fn(() => ""),
	buildSpeakerToneExamplesSystemPrompt: vi.fn(() => ""),
	stripLeadingSpeakerPrefix: vi.fn((text: string, speakerName: string) =>
		text.replace(new RegExp(`^${speakerName}:\\s*`), "")
	),
	maybePrefixSpeaker: vi.fn((text: string) => text)
}));

vi.mock("../../../src/utils/mentions", () => ({
	extractMentionedParticipantIds: vi.fn((text: string, participants: string[]) => {
		const matches = Array.from(text.matchAll(/@([A-Za-z0-9_-]+)/g)).map((match) => match[1]);
		return matches.filter((id) => participants.includes(id));
	})
}));

vi.mock("../../../src/events", () => ({
	dispatchAppEvent: vi.fn((name: string, detail: unknown) => {
		window.dispatchEvent(new CustomEvent(name, { detail }));
	}),
	dispatchEmptyAppEvent: vi.fn((name: string) => {
		window.dispatchEvent(new CustomEvent(name));
	}),
	onAppEvent: vi.fn()
}));

function bootstrapMessagingDom(): void {
	bootstrapAppDom();
}

function queueOpenRouterResponse(text: string, thinking?: string): void {
	testState.openRouterResults.push({ text, thinking });
}

function seedMockPersonas(personas: Array<{ id: string; persona: Partial<Personality> }>): void {
	testState.personas.clear();

	for (const entry of personas) {
		testState.personas.set(entry.id, {
			...defaultPersona,
			...entry.persona
		});
	}
}

function selectPersonality(personalityId: string): void {
	const card = document.createElement("label");
	card.id = `personality-${personalityId}`;

	const input = document.createElement("input");
	input.type = "radio";
	input.name = "personality";
	input.checked = true;

	card.append(input);
	document.body.append(card);
}

async function loadServices() {
	const dbService = await import("../../../src/services/Db.service");
	const chatsService = await import("../../../src/services/Chats.service");
	const messageService = await import("../../../src/services/Message.service");

	return {
		db: dbService.db,
		chatsService,
		messageService
	};
}

async function createAndLoadChat(args: {
	chatsService: Awaited<ReturnType<typeof loadServices>>["chatsService"];
	chat: Chat & { id: string };
}): Promise<string> {
	const id = await args.chatsService.addChatRecord(args.chat);
	const radio = document.querySelector<HTMLInputElement>(`#chat${id}`);
	if (!radio) {
		throw new Error(`Missing chat radio for ${id}`);
	}

	radio.click();
	await args.chatsService.loadChat(id);
	return id;
}

function getVisibleMessageElements(): HTMLElement[] {
	return Array.from(document.querySelectorAll<HTMLElement>(".message")).filter((element) => {
		return element.dataset.hidden !== "true" && element.style.display !== "none";
	});
}

function getVisibleMessageTexts(): string[] {
	return getVisibleMessageElements()
		.map((element) => {
			return (
				element.querySelector<HTMLElement>(".message-text-content")?.textContent ??
				element.querySelector<HTMLElement>(".message-text")?.textContent ??
				""
			);
		})
		.filter(Boolean);
}

describe("Message send lifecycle", () => {
	let db: Db | undefined;

	beforeEach(async () => {
		vi.resetModules();
		await resetIndexedDb();
		bootstrapMessagingDom();
		const attachmentsInput = document.querySelector<HTMLInputElement>("#attachments");
		if (!attachmentsInput) {
			throw new Error("Missing attachments input in test DOM");
		}
		Object.defineProperty(attachmentsInput, "files", {
			value: makeEmptyFileList(),
			writable: true,
			configurable: true
		});
		Object.defineProperty(globalThis, "DataTransfer", {
			value: MockDataTransfer,
			configurable: true
		});
		testState.personas.clear();
		testState.openRouterResults.length = 0;
		testState.googleGenerateContent.mockReset();
		testState.googleChatsCreate.mockReset();
		testState.settings.model = "openai/gpt-5.4";
		testState.settings.streamResponses = false;
		testState.settings.enableThinking = false;
		testState.settings.reasoningEffort = "high";
		testState.settings.geminiApiKey = "";
		testState.settings.apiKey = "";
		testState.settings.rpgGroupChatsProgressAutomatically = true;
		testState.settings.allowPersonaPinging = true;
		testState.settings.dynamicGroupChatPingOnly = false;
	});

	afterEach(async () => {
		db?.close();
		db = undefined;
		await resetIndexedDb();
	});

	it("sends a message and stores the mocked response in a normal chat", async () => {
		seedMockPersonas([
			{
				id: "persona-normal",
				persona: {
					name: "Normal Persona",
					description: "Replies in normal chats."
				}
			}
		]);

		queueOpenRouterResponse("Mocked assistant reply", "Mocked thinking");

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-normal",
				title: "Normal Chat",
				content: []
			})
		});

		await messageService.send("Hello normal chat", {
			targetChatId: chatId,
			selectedPersonalityId: "persona-normal",
			attachmentFiles: makeEmptyFileList()
		});

		const persistedChat = await testDb.chats.get(chatId);
		const visiblePersistedMessages = (persistedChat?.content ?? []).filter((message) => !message.hidden);
		expect(visiblePersistedMessages).toHaveLength(2);
		expect(visiblePersistedMessages[0]).toMatchObject({
			role: "user",
			parts: [expect.objectContaining({ text: "Hello normal chat" })]
		});
		expect(visiblePersistedMessages[1]).toMatchObject({
			role: "model",
			personalityid: "persona-normal",
			parts: [expect.objectContaining({ text: "Mocked assistant reply" })],
			thinking: "Mocked thinking",
			originModel: "openai/gpt-5.4"
		});

		const currentChat = await chatsService.getCurrentChat();
		const visibleCurrentMessages = (currentChat?.content ?? []).filter((message) => !message.hidden);
		expect(currentChat?.id).toBe(chatId);
		expect(visibleCurrentMessages.map((message) => message.role)).toEqual(["user", "model"]);
		expect(messageService.getIsGenerating(chatId)).toBe(false);

		const visibleDomMessages = getVisibleMessageElements();
		expect(visibleDomMessages).toHaveLength(2);
		expect(getVisibleMessageTexts()).toEqual(["Hello normal chat", "Mocked assistant reply"]);
		expect(document.querySelector("#chat-title")?.textContent).toBe("Normal Chat");
	});

	async function sendFirstMessageOnFreeModel(): Promise<{
		chats: Chat[];
		requestedModels: Array<string | undefined>;
	}> {
		seedMockPersonas([{ id: "persona-free", persona: { name: "Free Persona" } }]);
		testState.settings.model = "z-ai/glm-5.3:free";

		const { db: testDb, messageService } = await loadServices();
		db = testDb;
		const openRouterService = await import("../../../src/services/OpenRouter.service");

		await messageService.send("Hello on a free model", {
			selectedPersonalityId: "persona-free",
			attachmentFiles: makeEmptyFileList()
		});

		const requestedModels = vi
			.mocked(openRouterService.requestOpenRouterCompletion)
			.mock.calls.map(([args]) => args.request.model);
		return { chats: await testDb.chats.toArray(), requestedModels };
	}

	it("titles a new chat on a free model with that model, not the paid title model", async () => {
		queueOpenRouterResponse("Free Chat Title");
		queueOpenRouterResponse("Free reply");

		const { chats, requestedModels } = await sendFirstMessageOnFreeModel();

		expect(requestedModels, "an account without credits cannot run the paid title model").toEqual([
			"z-ai/glm-5.3:free",
			"z-ai/glm-5.3:free"
		]);
		expect(chats).toHaveLength(1);
		expect(chats[0].title).toBe("Free Chat Title");
		expect(getVisibleMessageTexts()).toEqual(["Hello on a free model", "Free reply"]);
	});

	it("still sends the first message on a free model when its title request is rate-limited", async () => {
		testState.openRouterResults.push({ text: "", error: new Error("Rate limit exceeded: free-models-per-min.") });
		queueOpenRouterResponse("Free reply");

		const { chats } = await sendFirstMessageOnFreeModel();

		expect(chats).toHaveLength(1);
		expect(chats[0].title).toBe("New Chat");
		expect(chats[0].content.filter((message) => !message.hidden).map((message) => message.role)).toEqual([
			"user",
			"model"
		]);
		expect(getVisibleMessageTexts()).toEqual(["Hello on a free model", "Free reply"]);
	});

	it("blocks over-limit Pro premium endpoint messages before persistence or fetch", async () => {
		seedMockPersonas([
			{
				id: "persona-premium-limit",
				persona: {
					name: "Premium Limit Persona",
					description: "Used for payload limit tests."
				}
			}
		]);

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const supabaseService = await import("../../../src/services/Supabase.service");
		const apiKeyInput = await import("../../../src/components/static/ApiKeyInput.component");
		const toastService = await import("../../../src/services/Toast.service");

		vi.mocked(supabaseService.getUserSubscription).mockResolvedValue({
			id: "sub-pro",
			user_id: "user-pro",
			status: "active",
			price_id: "price-pro"
		} as any);
		vi.mocked(supabaseService.getSubscriptionTier).mockReturnValue("pro");
		vi.mocked(apiKeyInput.shouldPreferPremiumEndpoint).mockReturnValue(true);

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-premium-limit",
				title: "Premium Limit Chat",
				content: []
			})
		});

		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		try {
			await messageService.send("x".repeat(PRO_MESSAGE_CHARACTER_LIMIT + 1), {
				targetChatId: chatId,
				selectedPersonalityId: "persona-premium-limit",
				attachmentFiles: makeEmptyFileList()
			});
		} finally {
			vi.unstubAllGlobals();
		}

		expect(fetchMock).not.toHaveBeenCalled();
		expect(toastService.warn).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Message too long"
			})
		);

		const persistedChat = await testDb.chats.get(chatId);
		expect(persistedChat?.content ?? []).toHaveLength(0);
		expect(getVisibleMessageElements()).toHaveLength(0);
		expect(messageService.getIsGenerating(chatId)).toBe(false);
	});

	it("blocks image generation and warns when out of image credits while preferring credits", async () => {
		seedMockPersonas([
			{
				id: "persona-no-credits",
				persona: {
					name: "No Credits Persona",
					description: "Handles image generations."
				}
			}
		]);

		testState.settings.model = "gemini-2.5-flash";
		testState.settings.geminiApiKey = "";
		testState.settings.apiKey = "";
		testState.settings.imageModel = "illustrious";

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({ id: "chat-no-credits", title: "No Credits Chat", content: [] })
		});

		const imageButton = await import("../../../src/components/static/ImageButton.component");
		const imageEditButton = await import("../../../src/components/static/ImageEditButton.component");
		vi.mocked(imageButton.isImageModeActive).mockReturnValue(true);
		vi.mocked(imageEditButton.isImageEditingActive).mockReturnValue(false);

		const supabaseService = await import("../../../src/services/Supabase.service");
		// Prefer image credits (default) but the account has none (type "google_only").
		vi.mocked(supabaseService.isImageGenerationAvailable).mockResolvedValue({
			enabled: true,
			type: "google_only"
		});

		const apiKeyInput = await import("../../../src/components/static/ApiKeyInput.component");
		vi.mocked(apiKeyInput.shouldPreferPremiumImageEndpoint).mockReturnValue(true);

		const toastService = await import("../../../src/services/Toast.service");
		vi.mocked(toastService.warn).mockClear();

		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		try {
			await messageService.send("Draw a comet", {
				targetChatId: chatId,
				selectedPersonalityId: "persona-no-credits",
				attachmentFiles: makeEmptyFileList()
			});
		} finally {
			vi.unstubAllGlobals();
		}

		expect(fetchMock).not.toHaveBeenCalled();
		expect(toastService.warn).toHaveBeenCalledWith(expect.objectContaining({ title: "Out of image credits" }));

		const persistedChat = await testDb.chats.get(chatId);
		expect(persistedChat?.content ?? []).toHaveLength(0);
	});

	it("allows image generation with credits without a Gemini API key", async () => {
		seedMockPersonas([
			{
				id: "persona-image",
				persona: {
					name: "Image Persona",
					description: "Handles image generations."
				}
			}
		]);

		testState.settings.model = "gemini-2.5-flash";
		testState.settings.geminiApiKey = "";
		testState.settings.apiKey = "";

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-image",
				title: "Image Chat",
				content: []
			})
		});

		const imageButton = await import("../../../src/components/static/ImageButton.component");
		const imageEditButton = await import("../../../src/components/static/ImageEditButton.component");
		vi.mocked(imageButton.isImageModeActive).mockReturnValue(true);
		vi.mocked(imageEditButton.isImageEditingActive).mockReturnValue(false);

		const supabaseService = await import("../../../src/services/Supabase.service");
		vi.mocked(supabaseService.isImageGenerationAvailable).mockResolvedValue({
			enabled: true,
			type: "all"
		});

		const toastService = await import("../../../src/services/Toast.service");
		vi.mocked(toastService.warn).mockClear();

		const fetchMock = vi.fn(async () => ({
			ok: true,
			arrayBuffer: vi.fn(async () => new ArrayBuffer(8)),
			headers: {
				get: (name: string) => {
					if (name === "Content-Type") return "image/png";
					if (name === "X-Request-Id") return "req-123";
					return null;
				}
			}
		}));
		vi.stubGlobal("fetch", fetchMock);

		try {
			await messageService.send("Draw a comet", {
				targetChatId: chatId,
				selectedPersonalityId: "persona-image",
				attachmentFiles: makeEmptyFileList()
			});
		} finally {
			vi.unstubAllGlobals();
		}

		expect(fetchMock).toHaveBeenCalledWith(
			expect.stringContaining("/functions/v1/handle-max-request"),
			expect.any(Object)
		);
		const requestOptions = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1];
		expect(JSON.parse(String(requestOptions.body))).toEqual({
			prompt: "Draw a comet",
			model: "illustrious",
			loras: [],
			negative_prompt: ""
		});
		expect(toastService.warn).not.toHaveBeenCalled();

		const persistedChat = await testDb.chats.get(chatId);
		const visiblePersistedMessages = (persistedChat?.content ?? []).filter((message) => !message.hidden);
		expect(visiblePersistedMessages).toHaveLength(2);
		expect(visiblePersistedMessages[1]?.generatedImages?.[0]).toMatchObject({
			mimeType: "image/png",
			base64: "mock-b64"
		});
	});

	it("routes a dedicated image model through OpenRouter without EDGE credits", async () => {
		seedMockPersonas([
			{
				id: "persona-openrouter-image",
				persona: { name: "OpenRouter Image Persona", description: "Handles image generations." }
			}
		]);
		testState.settings.imageModel = "gemini-2.5-flash-image";

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({ id: "chat-openrouter-image", title: "OpenRouter Image Chat", content: [] })
		});

		const imageButton = await import("../../../src/components/static/ImageButton.component");
		const imageEditButton = await import("../../../src/components/static/ImageEditButton.component");
		const apiKeyInput = await import("../../../src/components/static/ApiKeyInput.component");
		const supabaseService = await import("../../../src/services/Supabase.service");
		const openRouterService = await import("../../../src/services/OpenRouter.service");
		vi.mocked(imageButton.isImageModeActive).mockReturnValue(true);
		vi.mocked(imageEditButton.isImageEditingActive).mockReturnValue(false);
		vi.mocked(apiKeyInput.shouldPreferPremiumImageEndpoint).mockReturnValue(false);
		vi.mocked(apiKeyInput.hasOpenRouterApiKey).mockReturnValue(true);
		vi.mocked(supabaseService.isImageGenerationAvailable).mockResolvedValue({ enabled: true, type: "google_only" });
		testState.openRouterResults.push({ text: "", image: { mimeType: "image/png", base64: "openrouter-b64" } });

		await messageService.send("Draw a comet", {
			targetChatId: chatId,
			selectedPersonalityId: "persona-openrouter-image",
			attachmentFiles: makeEmptyFileList()
		});

		expect(vi.mocked(openRouterService.requestOpenRouterCompletion)).toHaveBeenCalledWith(
			expect.objectContaining({
				apiKey: "test-openrouter-key",
				request: expect.objectContaining({
					model: "google/gemini-2.5-flash-image",
					modalities: ["image"]
				})
			})
		);
		const persistedChat = await testDb.chats.get(chatId);
		expect(persistedChat?.content.at(-1)?.generatedImages?.[0]).toMatchObject({ base64: "openrouter-b64" });
	});

	it("routes a dedicated image model through Google without EDGE credits", async () => {
		seedMockPersonas([
			{
				id: "persona-google-image",
				persona: { name: "Google Image Persona", description: "Handles image generations." }
			}
		]);
		testState.settings.imageModel = "gemini-3-pro-image-preview";
		testState.settings.geminiApiKey = "test-gemini-key";

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({ id: "chat-google-image", title: "Google Image Chat", content: [] })
		});

		const imageButton = await import("../../../src/components/static/ImageButton.component");
		const imageEditButton = await import("../../../src/components/static/ImageEditButton.component");
		const apiKeyInput = await import("../../../src/components/static/ApiKeyInput.component");
		const supabaseService = await import("../../../src/services/Supabase.service");
		vi.mocked(imageButton.isImageModeActive).mockReturnValue(true);
		vi.mocked(imageEditButton.isImageEditingActive).mockReturnValue(false);
		vi.mocked(apiKeyInput.shouldPreferPremiumImageEndpoint).mockReturnValue(false);
		vi.mocked(apiKeyInput.hasGeminiApiKey).mockReturnValue(true);
		vi.mocked(supabaseService.isImageGenerationAvailable).mockResolvedValue({ enabled: true, type: "google_only" });
		testState.googleGenerateContent.mockResolvedValue({
			candidates: [{ content: { parts: [{ inlineData: { data: "google-b64", mimeType: "image/png" } }] } }]
		});

		await messageService.send("Draw a comet", {
			targetChatId: chatId,
			selectedPersonalityId: "persona-google-image",
			attachmentFiles: makeEmptyFileList()
		});

		expect(testState.googleGenerateContent).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "gemini-3-pro-image-preview",
				config: { responseModalities: ["IMAGE"] }
			})
		);
		const persistedChat = await testDb.chats.get(chatId);
		expect(persistedChat?.content.at(-1)?.generatedImages?.[0]).toMatchObject({ base64: "google-b64" });
	});

	it("sends a message and stores ordered mocked replies in an RPG group chat", async () => {
		seedMockPersonas([
			{
				id: "persona-rpg-a",
				persona: {
					name: "RPG Alpha",
					description: "First RPG responder."
				}
			},
			{
				id: "persona-rpg-b",
				persona: {
					name: "RPG Beta",
					description: "Second RPG responder."
				}
			}
		]);

		queueOpenRouterResponse('{"kind":"reply","text":"Alpha takes the lead."}');
		queueOpenRouterResponse('{"kind":"reply","text":"Beta follows up."}');

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;

		const groupChat: GroupChatConfig = {
			mode: "rpg",
			participantIds: ["persona-rpg-a", "persona-rpg-b"],
			rpg: {
				turnOrder: ["user", "persona-rpg-a", "persona-rpg-b"],
				narratorEnabled: false
			}
		};

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-rpg",
				title: "RPG Group Chat",
				content: [],
				groupChat
			})
		});

		await messageService.send("Advance the round", {
			targetChatId: chatId,
			selectedPersonalityId: "persona-rpg-a",
			attachmentFiles: makeEmptyFileList()
		});

		const persistedChat = await testDb.chats.get(chatId);
		const visiblePersistedMessages = (persistedChat?.content ?? []).filter((message) => !message.hidden);
		expect(visiblePersistedMessages).toHaveLength(3);
		expect(
			visiblePersistedMessages.map((message) => ({
				role: message.role,
				personalityid: message.personalityid,
				text: message.parts[0]?.text,
				roundIndex: message.roundIndex
			}))
		).toEqual([
			{ role: "user", personalityid: undefined, text: "Advance the round", roundIndex: 1 },
			{ role: "model", personalityid: "persona-rpg-a", text: "Alpha takes the lead.", roundIndex: 1 },
			{ role: "model", personalityid: "persona-rpg-b", text: "Beta follows up.", roundIndex: 1 }
		]);

		const currentChat = await chatsService.getCurrentChat();
		expect(currentChat?.groupChat?.mode).toBe("rpg");
		expect(messageService.getIsGenerating(chatId)).toBe(false);

		const roundBlock = document.querySelector<HTMLElement>(".round-block[data-round-index='1']");
		expect(roundBlock).not.toBeNull();
		const visibleDomMessages = Array.from(roundBlock?.querySelectorAll<HTMLElement>(".message") ?? []);
		expect(visibleDomMessages).toHaveLength(3);
		expect(
			visibleDomMessages.map((element) => {
				return (
					element.querySelector<HTMLElement>(".message-text-content")?.textContent ??
					element.querySelector<HTMLElement>(".message-text")?.textContent ??
					undefined
				);
			})
		).toEqual(["Advance the round", "Alpha takes the lead.", "Beta follows up."]);
	});

	it("sends a message and stores a mocked reply in a dynamic group chat", async () => {
		seedMockPersonas([
			{
				id: "persona-dyn-a",
				persona: {
					name: "Dynamic Alpha",
					description: "Dynamic responder.",
					independence: 0
				}
			},
			{
				id: "persona-dyn-b",
				persona: {
					name: "Dynamic Beta",
					description: "Unused secondary participant.",
					independence: 3
				}
			}
		]);

		queueOpenRouterResponse("Dynamic Alpha replies to the ping.");

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const openRouterService = await import("../../../src/services/OpenRouter.service");
		const dynamicGroupChatService = await import("../../../src/services/DynamicGroupChat");

		const groupChat: GroupChatConfig = {
			mode: "dynamic",
			participantIds: ["persona-dyn-a"],
			dynamic: {
				allowPings: false,
				maxMessageGuardById: {
					"persona-dyn-a": 1
				}
			}
		};

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-dynamic",
				title: "Dynamic Group Chat",
				content: [],
				groupChat
			})
		});

		expect(chatsService.getCurrentChatId()).toBe(chatId);
		expect((await chatsService.getCurrentChat())?.groupChat?.mode).toBe("dynamic");
		vi.spyOn(Math, "random").mockReturnValue(0);

		await dynamicGroupChatService.sendGroupChatDynamic({
			msg: "Step in here",
			attachmentFiles: makeEmptyFileList(),
			isInternetSearchEnabled: false,
			isPremiumEndpointPreferred: false,
			shouldEnforceThoughtSignaturesInHistory: false
		});

		await waitForCondition(
			async () => vi.mocked(openRouterService.requestOpenRouterCompletion).mock.calls.length === 1,
			"Timed out waiting for dynamic provider call"
		);

		await waitForCondition(async () => {
			const chat = await testDb.chats.get(chatId);
			return (chat?.content ?? []).filter((message) => !message.hidden).length >= 2;
		}, "Timed out waiting for dynamic response to persist");

		const persistedChat = await testDb.chats.get(chatId);
		const visiblePersistedMessages = (persistedChat?.content ?? []).filter((message) => !message.hidden);
		expect(visiblePersistedMessages).toHaveLength(2);
		expect(visiblePersistedMessages[0]).toMatchObject({
			role: "user",
			parts: [expect.objectContaining({ text: "Step in here" })]
		});
		expect(visiblePersistedMessages[1]).toMatchObject({
			role: "model",
			personalityid: "persona-dyn-a",
			parts: [expect.objectContaining({ text: "Dynamic Alpha replies to the ping." })]
		});

		const currentChat = await chatsService.getCurrentChat();
		expect(currentChat?.groupChat?.mode).toBe("dynamic");
		expect(chatsService.getCurrentChatId()).toBe(chatId);
		expect(messageService.getIsGenerating(chatId)).toBe(false);

		await waitForCondition(
			async () => getVisibleMessageElements().length === 2,
			"Timed out waiting for dynamic response to render"
		);
		expect(getVisibleMessageTexts()).toEqual(["Step in here", "Dynamic Alpha replies to the ping."]);
	});

	it("aborts generation and preserves the partial response safely", async () => {
		seedMockPersonas([
			{
				id: "persona-abort",
				persona: {
					name: "Abort Persona",
					description: "Used for abort lifecycle tests."
				}
			}
		]);

		testState.settings.streamResponses = true;

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const openRouterService = await import("../../../src/services/OpenRouter.service");

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-abort",
				title: "Abort Chat",
				content: []
			})
		});

		vi.mocked(openRouterService.requestOpenRouterCompletion).mockImplementationOnce(
			async ({ onText, onThinking }) => {
				await onThinking?.({ thinking: "Partial thinking trace", delta: "Partial thinking trace" });
				await onText?.({ text: "Partial assistant reply", delta: "Partial assistant reply" });
				messageService.abortGeneration(chatId);
				throw new DOMException("The operation was aborted.", "AbortError");
			}
		);

		await messageService.send("Interrupt me", {
			targetChatId: chatId,
			selectedPersonalityId: "persona-abort",
			attachmentFiles: makeEmptyFileList()
		});

		const persistedChat = await testDb.chats.get(chatId);
		const visiblePersistedMessages = (persistedChat?.content ?? []).filter((message) => !message.hidden);
		expect(visiblePersistedMessages).toHaveLength(2);
		expect(visiblePersistedMessages[0]).toMatchObject({
			role: "user",
			parts: [expect.objectContaining({ text: "Interrupt me" })]
		});
		expect(visiblePersistedMessages[1]).toMatchObject({
			role: "model",
			personalityid: "persona-abort",
			interrupted: true,
			thinking: "Partial thinking trace",
			parts: [expect.objectContaining({ text: "Partial assistant reply" })],
			originModel: "openai/gpt-5.4"
		});

		const currentChat = await chatsService.getCurrentChat();
		const visibleCurrentMessages = (currentChat?.content ?? []).filter((message) => !message.hidden);
		expect(currentChat?.id).toBe(chatId);
		expect(visibleCurrentMessages).toHaveLength(2);
		expect(visibleCurrentMessages[1]).toMatchObject({
			interrupted: true,
			thinking: "Partial thinking trace",
			parts: [expect.objectContaining({ text: "Partial assistant reply" })]
		});
		expect(messageService.getIsGenerating(chatId)).toBe(false);

		await waitForCondition(
			async () => getVisibleMessageElements().length === 2,
			"Timed out waiting for aborted response DOM to settle"
		);
		expect(getVisibleMessageTexts()).toEqual(["Interrupt me", "Partial assistant reply"]);
		expect(document.querySelector("#chat-title")?.textContent).toBe("Abort Chat");
		expect(
			document.querySelector<HTMLElement>(".message:last-of-type .message-text")?.classList.contains("is-loading")
		).toBe(false);
	});

	it("regenerate prunes only the expected tail", async () => {
		seedMockPersonas([
			{
				id: "persona-regen",
				persona: {
					name: "Regen Persona",
					description: "Used for regeneration tests."
				}
			}
		]);
		selectPersonality("persona-regen");

		queueOpenRouterResponse("Regenerated second reply", "Regenerated thinking");

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const openRouterService = await import("../../../src/services/OpenRouter.service");

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-regenerate",
				title: "Regenerate Chat",
				content: [
					makeUserMessage("First prompt"),
					makeModelMessage("First reply", { personalityid: "persona-regen", originModel: "openai/gpt-5.4" }),
					{
						role: "model",
						hidden: true,
						personalityid: "persona-regen",
						parts: [{ text: "__persona_marker__:persona-regen" }]
					},
					makeUserMessage("Second prompt"),
					makeModelMessage("Second reply", { personalityid: "persona-regen", originModel: "openai/gpt-5.4" }),
					makeUserMessage("Third prompt"),
					makeModelMessage("Third reply", { personalityid: "persona-regen", originModel: "openai/gpt-5.4" })
				]
			})
		});

		expect(getVisibleMessageTexts()).toEqual([
			"First prompt",
			"First reply",
			"Second prompt",
			"Second reply",
			"Third prompt",
			"Third reply"
		]);

		await messageService.regenerate(4);

		expect(vi.mocked(openRouterService.requestOpenRouterCompletion).mock.calls.length).toBe(1);
		await chatsService.waitForPendingWrites(chatId);

		const persistedChat = await testDb.chats.get(chatId);
		const persistedContent = persistedChat?.content ?? [];
		const visiblePersistedMessages = persistedContent.filter((message) => !message.hidden);
		expect(visiblePersistedMessages.map((message) => message.parts[0]?.text)).toEqual([
			"First prompt",
			"First reply",
			"Second prompt",
			"Regenerated second reply"
		]);
		expect(persistedContent.some((message) => message.parts[0]?.text === "Third prompt")).toBe(false);
		expect(persistedContent.some((message) => message.parts[0]?.text === "Third reply")).toBe(false);
		const secondPromptIndex = persistedContent.findIndex((message) => message.parts[0]?.text === "Second prompt");
		expect(secondPromptIndex).toBeGreaterThan(0);
		expect(persistedContent[secondPromptIndex - 1]).toMatchObject({
			hidden: true,
			personalityid: "persona-regen"
		});
		expect(persistedContent.at(-1)).toMatchObject({
			role: "model",
			personalityid: "persona-regen",
			parts: [expect.objectContaining({ text: "Regenerated second reply" })]
		});

		const currentChat = await chatsService.getCurrentChat();
		expect(
			(currentChat?.content ?? []).filter((message) => !message.hidden).map((message) => message.parts[0]?.text)
		).toEqual(["First prompt", "First reply", "Second prompt", "Regenerated second reply"]);
		expect((currentChat?.content ?? []).some((message) => message.parts[0]?.text === "Third prompt")).toBe(false);
		expect((currentChat?.content ?? []).some((message) => message.parts[0]?.text === "Third reply")).toBe(false);
		expect(messageService.getIsGenerating(chatId)).toBe(false);

		await waitForCondition(
			async () => getVisibleMessageElements().length === 4,
			"Timed out waiting for regenerated DOM to settle"
		);
		expect(getVisibleMessageTexts()).toEqual([
			"First prompt",
			"First reply",
			"Second prompt",
			"Regenerated second reply"
		]);
		expect(document.querySelector(".message-container")?.textContent).not.toContain("Third prompt");
		expect(document.querySelector(".message-container")?.textContent).not.toContain("Third reply");
	});

	it("regenerate uses the currently selected persona instead of the original response persona", async () => {
		seedMockPersonas([
			{
				id: "persona-original",
				persona: {
					name: "Original Persona",
					description: "Responded to the original message."
				}
			},
			{
				id: "persona-selected",
				persona: {
					name: "Selected Persona",
					description: "Currently selected before regeneration."
				}
			}
		]);
		selectPersonality("persona-selected");

		queueOpenRouterResponse("Regenerated with selected persona");

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-regenerate-selected-persona",
				title: "Regenerate Selected Persona Chat",
				content: [
					makeUserMessage("Original prompt"),
					makeModelMessage("Original reply", {
						personalityid: "persona-original",
						originModel: "openai/gpt-5.4"
					})
				]
			})
		});

		await messageService.regenerate(1);
		await chatsService.waitForPendingWrites(chatId);

		const persistedChat = await testDb.chats.get(chatId);
		const visiblePersistedMessages = (persistedChat?.content ?? []).filter((message) => !message.hidden);
		expect(visiblePersistedMessages.map((message) => message.parts[0]?.text)).toEqual([
			"Original prompt",
			"Regenerated with selected persona"
		]);
		expect(visiblePersistedMessages.at(-1)).toMatchObject({
			role: "model",
			personalityid: "persona-selected",
			parts: [expect.objectContaining({ text: "Regenerated with selected persona" })]
		});

		const currentChat = await chatsService.getCurrentChat();
		expect((currentChat?.content ?? []).filter((message) => !message.hidden).at(-1)).toMatchObject({
			role: "model",
			personalityid: "persona-selected"
		});
		expect(messageService.getIsGenerating(chatId)).toBe(false);

		await waitForCondition(
			async () => getVisibleMessageTexts().length === 2,
			"Timed out waiting for selected persona regeneration DOM to settle"
		);
		expect(getVisibleMessageTexts()).toEqual(["Original prompt", "Regenerated with selected persona"]);
		expect(document.querySelector<HTMLElement>(".message:last-of-type .message-role")?.textContent).toBe(
			"Selected Persona"
		);
	});

	it("regeneration in an RPG group chat round prunes later round DOM and state consistently", async () => {
		seedMockPersonas([
			{
				id: "persona-rpg-a",
				persona: {
					name: "RPG Alpha",
					description: "First RPG responder."
				}
			},
			{
				id: "persona-rpg-b",
				persona: {
					name: "RPG Beta",
					description: "Second RPG responder."
				}
			},
			{
				id: "persona-rpg-c",
				persona: {
					name: "RPG Gamma",
					description: "Third RPG responder."
				}
			},
			{
				id: "persona-rpg-d",
				persona: {
					name: "RPG Delta",
					description: "Fourth RPG responder."
				}
			}
		]);

		queueOpenRouterResponse('{"kind":"skip","text":"Alpha steps back."}');
		queueOpenRouterResponse('{"kind":"reply","text":"Beta speaks."}');
		queueOpenRouterResponse('{"kind":"skip","text":"Gamma steps aside."}');
		queueOpenRouterResponse('{"kind":"reply","text":"Delta closes the round."}');
		queueOpenRouterResponse('{"kind":"reply","text":"Beta regenerated."}');
		queueOpenRouterResponse('{"kind":"reply","text":"Gamma regenerated."}');
		queueOpenRouterResponse('{"kind":"reply","text":"Delta regenerated."}');

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const openRouterService = await import("../../../src/services/OpenRouter.service");

		const groupChat: GroupChatConfig = {
			mode: "rpg",
			participantIds: ["persona-rpg-a", "persona-rpg-b", "persona-rpg-c", "persona-rpg-d"],
			rpg: {
				turnOrder: ["user", "persona-rpg-a", "persona-rpg-b", "persona-rpg-c", "persona-rpg-d"],
				narratorEnabled: false
			}
		};

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-rpg-regenerate",
				title: "RPG Regenerate Chat",
				content: [],
				groupChat
			})
		});

		await messageService.send("Round one prompt", {
			targetChatId: chatId,
			selectedPersonalityId: "persona-rpg-a",
			attachmentFiles: makeEmptyFileList()
		});

		await waitForCondition(
			async () => getVisibleMessageTexts().length === 3,
			"Timed out waiting for initial RPG round render"
		);
		expect(getVisibleMessageTexts()).toEqual(["Round one prompt", "Beta speaks.", "Delta closes the round."]);

		const initialRoundBlock = document.querySelector<HTMLElement>(".round-block[data-round-index='1']");
		expect(initialRoundBlock).not.toBeNull();
		expect(initialRoundBlock?.querySelectorAll(".message, .skip-notice")).toHaveLength(5);

		const initialSkipNotices = Array.from(initialRoundBlock?.querySelectorAll<HTMLElement>(".skip-notice") ?? []);
		expect(initialSkipNotices).toHaveLength(2);
		expect(initialSkipNotices[0]?.textContent).toContain("RPG Alpha skipped their turn: Alpha steps back.");
		expect(initialSkipNotices[1]?.textContent).toContain("RPG Gamma skipped their turn: Gamma steps aside.");

		vi.mocked(openRouterService.requestOpenRouterCompletion).mockClear();

		const roundOneBetaMessage = Array.from(
			document.querySelectorAll<HTMLElement>(".message[data-round-index='1']")
		).find((element) => element.querySelector(".message-text-content")?.textContent === "Beta speaks.");
		expect(roundOneBetaMessage).not.toBeUndefined();

		const refreshButton = roundOneBetaMessage?.querySelector<HTMLButtonElement>(".btn-refresh");
		expect(refreshButton).not.toBeNull();
		refreshButton?.click();

		await waitForCondition(
			async () => vi.mocked(openRouterService.requestOpenRouterCompletion).mock.calls.length === 3,
			"Timed out waiting for RPG regenerate provider calls"
		);
		await chatsService.waitForPendingWrites(chatId);

		const persistedChat = await testDb.chats.get(chatId);
		expect(persistedChat?.content).toHaveLength(5);

		const persistedVisibleMessages = (persistedChat?.content ?? []).filter((message) => !message.hidden);
		expect(
			persistedVisibleMessages.map((message) => ({
				text: message.parts[0]?.text,
				roundIndex: message.roundIndex,
				personalityid: message.personalityid
			}))
		).toEqual([
			{ text: "Round one prompt", roundIndex: 1, personalityid: undefined },
			{ text: "Beta regenerated.", roundIndex: 1, personalityid: "persona-rpg-b" },
			{ text: "Gamma regenerated.", roundIndex: 1, personalityid: "persona-rpg-c" },
			{ text: "Delta regenerated.", roundIndex: 1, personalityid: "persona-rpg-d" }
		]);
		expect(
			(persistedChat?.content ?? []).some(
				(message) =>
					message.hidden &&
					message.personalityid === "persona-rpg-a" &&
					message.parts[0]?.text === "__ai_skip_turn__" &&
					message.roundIndex === 1
			)
		).toBe(true);
		expect(
			(persistedChat?.content ?? []).some(
				(message) =>
					message.hidden &&
					message.personalityid === "persona-rpg-c" &&
					message.parts[0]?.text === "__ai_skip_turn__" &&
					message.roundIndex === 1
			)
		).toBe(false);

		const currentChat = await chatsService.getCurrentChat();
		expect(currentChat?.content).toHaveLength(5);
		expect(
			(currentChat?.content ?? [])
				.filter((message) => !message.hidden)
				.map((message) => ({
					text: message.parts[0]?.text,
					roundIndex: message.roundIndex,
					personalityid: message.personalityid
				}))
		).toEqual([
			{ text: "Round one prompt", roundIndex: 1, personalityid: undefined },
			{ text: "Beta regenerated.", roundIndex: 1, personalityid: "persona-rpg-b" },
			{ text: "Gamma regenerated.", roundIndex: 1, personalityid: "persona-rpg-c" },
			{ text: "Delta regenerated.", roundIndex: 1, personalityid: "persona-rpg-d" }
		]);
		expect(
			(currentChat?.content ?? []).some(
				(message) =>
					message.hidden &&
					message.personalityid === "persona-rpg-a" &&
					message.parts[0]?.text === "__ai_skip_turn__" &&
					message.roundIndex === 1
			)
		).toBe(true);
		expect(
			(currentChat?.content ?? []).some(
				(message) =>
					message.hidden &&
					message.personalityid === "persona-rpg-c" &&
					message.parts[0]?.text === "__ai_skip_turn__" &&
					message.roundIndex === 1
			)
		).toBe(false);
		expect(messageService.getIsGenerating(chatId)).toBe(false);

		await waitForCondition(
			async () => getVisibleMessageElements().length >= 4,
			"Timed out waiting for group regeneration DOM to settle"
		);
		expect(getVisibleMessageTexts()).toEqual([
			"Round one prompt",
			"Beta regenerated.",
			"Gamma regenerated.",
			"Delta regenerated."
		]);

		const roundOneBlock = document.querySelector<HTMLElement>(".round-block[data-round-index='1']");
		expect(roundOneBlock).not.toBeNull();
		expect(document.querySelectorAll(".round-block")).toHaveLength(1);
		expect(roundOneBlock?.querySelectorAll(".message, .skip-notice")).toHaveLength(5);

		expect(
			Array.from(roundOneBlock?.querySelectorAll<HTMLElement>(".message") ?? []).map((element) => {
				return (
					element.querySelector<HTMLElement>(".message-text-content")?.textContent ??
					element.querySelector<HTMLElement>(".message-text")?.textContent ??
					undefined
				);
			})
		).toEqual(["Round one prompt", "Beta regenerated.", "Gamma regenerated.", "Delta regenerated."]);

		const roundOneSkipNotices = Array.from(roundOneBlock?.querySelectorAll<HTMLElement>(".skip-notice") ?? []);
		expect(roundOneSkipNotices).toHaveLength(1);
		expect(roundOneSkipNotices[0]?.textContent).toContain("RPG Alpha skipped their turn: Alpha steps back.");
	});
	it.each([
		["the reply fails", { error: new Error("network dropped") }],
		["the reply succeeds", {}]
	])("ends generation when the chat cannot be saved after %s", async (_case, outcome) => {
		seedMockPersonas([{ id: "persona-normal", persona: { name: "Normal Persona" } }]);
		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({ id: "chat-save-fails", title: "Save fails", content: [] })
		});
		testState.openRouterResults.push({
			text: "Reply that never gets saved",
			...outcome,
			// Storage starts refusing writes mid-reply, as a full disk or a failed sync push would.
			whileInFlight: () => {
				vi.spyOn(testDb.chats, "put").mockRejectedValue(new Error("QuotaExceededError"));
			}
		});
		const generationEvents: Array<{ chatId: string; isGenerating: boolean }> = [];
		window.addEventListener("generation-state-changed", (event) => {
			generationEvents.push((event as CustomEvent).detail);
		});

		await messageService
			.send("Hello", {
				targetChatId: chatId,
				selectedPersonalityId: "persona-normal",
				attachmentFiles: makeEmptyFileList()
			})
			.catch(() => undefined);

		expect(messageService.getIsGenerating(chatId), "the chat should not stay stuck generating").toBe(false);
		expect(generationEvents.at(-1)).toMatchObject({ chatId, isGenerating: false });
	});
	it("ends generation when an RPG round cannot be saved", async () => {
		seedMockPersonas([
			{ id: "persona-rpg-a", persona: { name: "RPG Alpha" } },
			{ id: "persona-rpg-b", persona: { name: "RPG Beta" } }
		]);
		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;
		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({
				id: "chat-rpg-save-fails",
				title: "RPG save fails",
				content: [],
				groupChat: {
					mode: "rpg",
					participantIds: ["persona-rpg-a", "persona-rpg-b"],
					rpg: { turnOrder: ["user", "persona-rpg-a", "persona-rpg-b"], narratorEnabled: false }
				}
			})
		});
		testState.openRouterResults.push({
			text: '{"kind":"reply","text":"Alpha speaks."}',
			whileInFlight: () => {
				vi.spyOn(testDb.chats, "put").mockRejectedValue(new Error("QuotaExceededError"));
			}
		});

		await messageService
			.send("Advance the round", {
				targetChatId: chatId,
				selectedPersonalityId: "persona-rpg-a",
				attachmentFiles: makeEmptyFileList()
			})
			.catch(() => undefined);

		expect(messageService.getIsGenerating(chatId), "the RPG chat should not stay stuck generating").toBe(false);
	});

	async function sendViaPremiumAndCaptureRequest(
		attachmentFiles: FileList
	): Promise<{ chatId: string; body: unknown }> {
		seedMockPersonas([{ id: "persona-chat-id", persona: { name: "Chat Id Persona" } }]);

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;

		const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ text: "Mocked reply" }) }));
		const supabaseService = await import("../../../src/services/Supabase.service");
		const apiKeyInput = await import("../../../src/components/static/ApiKeyInput.component");
		vi.mocked(supabaseService.getUserSubscription).mockResolvedValue({
			id: "sub-pro",
			user_id: "user-pro",
			status: "active",
			price_id: "price-pro"
		} as any);
		vi.mocked(supabaseService.getSubscriptionTier).mockReturnValue("pro");
		vi.mocked(apiKeyInput.shouldPreferPremiumEndpoint).mockReturnValue(true);
		vi.stubGlobal("fetch", fetchMock);

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({ id: "chat-with-id", title: "Chat Id Chat", content: [] })
		});

		try {
			await messageService.send("Which chat is this?", {
				targetChatId: chatId,
				selectedPersonalityId: "persona-chat-id",
				attachmentFiles
			});
		} finally {
			vi.unstubAllGlobals();
		}

		const requestOptions = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1];
		return { chatId, body: requestOptions?.body };
	}

	it("sends the premium endpoint the chat id on a JSON request", async () => {
		const { chatId, body } = await sendViaPremiumAndCaptureRequest(makeEmptyFileList());

		expect(typeof body, "a message without attachments is sent as JSON").toBe("string");
		expect(JSON.parse(String(body)).chatId).toBe(chatId);
	});

	it("never sends the premium endpoint a saved free model, which it does not serve", async () => {
		testState.settings.model = "openrouter/free";

		const { body } = await sendViaPremiumAndCaptureRequest(makeEmptyFileList());
		const sentModel = JSON.parse(String(body)).settings.model;

		expect(sentModel, "the free model reached the premium endpoint").not.toBe("openrouter/free");
		expect(sentModel).toEqual(expect.any(String));
	});

	it("sends the premium endpoint the chat id on a multipart request with attachments", async () => {
		const { chatId, body } = await sendViaPremiumAndCaptureRequest(
			makeFileList([new File(["some notes"], "notes.txt", { type: "text/plain" })])
		);

		expect(body, "a message with attachments is sent as multipart form data").toBeInstanceOf(FormData);
		expect((body as FormData).get("chatId")).toBe(chatId);
	});

	async function sendAndCaptureThinkingConfig(args: {
		route: "premium" | "local-gemini";
	}): Promise<Record<string, unknown> | undefined> {
		seedMockPersonas([{ id: "persona-effort", persona: { name: "Effort Persona" } }]);

		const { db: testDb, chatsService, messageService } = await loadServices();
		db = testDb;

		const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ text: "Mocked reply" }) }));
		if (args.route === "premium") {
			const supabaseService = await import("../../../src/services/Supabase.service");
			const apiKeyInput = await import("../../../src/components/static/ApiKeyInput.component");
			vi.mocked(supabaseService.getUserSubscription).mockResolvedValue({
				id: "sub-pro",
				user_id: "user-pro",
				status: "active",
				price_id: "price-pro"
			} as any);
			vi.mocked(supabaseService.getSubscriptionTier).mockReturnValue("pro");
			vi.mocked(apiKeyInput.shouldPreferPremiumEndpoint).mockReturnValue(true);
			vi.stubGlobal("fetch", fetchMock);
		} else {
			testState.settings.geminiApiKey = "test-gemini-key";
			testState.googleChatsCreate.mockReturnValue({
				sendMessage: vi.fn(async () => ({ candidates: [{ content: { parts: [{ text: "Mocked reply" }] } }] }))
			});
		}

		const chatId = await createAndLoadChat({
			chatsService,
			chat: makeChat({ id: "chat-effort", title: "Effort Chat", content: [] })
		});

		try {
			await messageService.send("How hard will you think?", {
				targetChatId: chatId,
				selectedPersonalityId: "persona-effort",
				attachmentFiles: makeEmptyFileList()
			});
		} finally {
			vi.unstubAllGlobals();
		}

		if (args.route === "premium") {
			const requestOptions = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1];
			return JSON.parse(String(requestOptions?.body)).settings.thinkingConfig;
		}
		return testState.googleChatsCreate.mock.calls[0]?.[0]?.config?.thinkingConfig;
	}

	it("sends the premium endpoint the chosen effort moved to the model's nearest level, without a token budget", async () => {
		testState.settings.model = "openai/gpt-5.4";
		testState.settings.enableThinking = true;
		testState.settings.reasoningEffort = "max";

		const thinkingConfig = await sendAndCaptureThinkingConfig({ route: "premium" });

		expect(thinkingConfig).toEqual({ includeThoughts: true, reasoningEffort: "xhigh" });
	});

	it("sends the premium endpoint the lowest level for a thinking-required model while thinking is off", async () => {
		testState.settings.model = "google/gemini-3.5-flash";
		testState.settings.enableThinking = false;
		testState.settings.reasoningEffort = "high";

		const thinkingConfig = await sendAndCaptureThinkingConfig({ route: "premium" });

		expect(thinkingConfig).toEqual({ includeThoughts: false, reasoningEffort: "minimal" });
	});

	it("sends the local Gemini SDK a thinking level and never the premium-only reasoningEffort field", async () => {
		testState.settings.model = "gemini-3.5-flash";
		testState.settings.enableThinking = true;
		testState.settings.reasoningEffort = "max";

		const thinkingConfig = await sendAndCaptureThinkingConfig({ route: "local-gemini" });

		expect(thinkingConfig).toEqual({ includeThoughts: true, thinkingLevel: "HIGH" });
	});
});
