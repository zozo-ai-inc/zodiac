import type { ChatModelDefinition, ReasoningEffort } from "./Models";

export type DelimiterPreset = "zodiac" | "novel" | "custom";

export interface DelimiterInstructions {
	dialogue: string;
	action: string;
	thought: string;
}

/** The user's choices, one per storage key. */
export interface SavedSettings {
	geminiApiKey: string;
	openRouterApiKey: string;
	maxTokens: string;
	/** Hundredths: "60" is a temperature of 0.6. */
	temperature: string;
	/** The models are empty until the first save, which stores the ones shown at the time. */
	model: string;
	imageModel: string;
	imageEditModel: string;
	roleplaySuggestionModel: string;
	autoscroll: boolean;
	streamResponses: boolean;
	rpgGroupChatsProgressAutomatically: boolean;
	allowPersonaPinging: boolean;
	dynamicGroupChatPingOnly: boolean;
	fullWidthChat: boolean;
	enableThinking: boolean;
	reasoningEffort: ReasoningEffort;
	uiScale: number;
	delimiterPreset: DelimiterPreset;
	customDialogueInstruction: string;
	customActionInstruction: string;
	customThoughtInstruction: string;
	preferPremiumEndpoint: boolean;
	preferPremiumImageEndpoint: boolean;
}

/**
 * What the app uses and shows: the saved choices, with the models and thinking moved to what is
 * available right now, plus the access that decides it. Model ids are empty while none is available.
 */
export interface SettingsState extends SavedSettings {
	/** The account's plan includes the premium endpoint. */
	hasPremiumAccess: boolean;
	/** Chats go through the premium endpoint: the plan includes it and the user prefers it. */
	isPremiumMode: boolean;
	/** The account can generate images without its own API key. */
	hasHostedImageAccess: boolean;
	chatModels: ChatModelDefinition[];
	roleplaySuggestionModels: ChatModelDefinition[];
}
