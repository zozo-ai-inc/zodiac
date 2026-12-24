import type { Content } from "@google/genai";
import { HarmBlockThreshold, HarmCategory } from "@google/genai";
import * as supabaseService from "./Supabase.service";
import type { User } from "../types/User";
import type { SubscriptionTier } from "../types/Supabase";
import type { DelimiterInstructions, DelimiterPreset, SavedSettings, SettingsState } from "../types/Settings";
import {
	DEFAULT_REASONING_EFFORT,
	getAccessibleChatModels,
	getAccessibleRoleplaySuggestionModels,
	getChatModelDefinition,
	getPremiumEndpointChatModel,
	getValidChatModel,
	getValidRoleplaySuggestionModel,
	isChatModelDeprecated,
	isReasoningEffort,
	modelRequiresThinking,
	modelSupportsThinking,
	type ChatModelAccess,
	type ChatModelDefinition
} from "../types/Models";
import { getValidImageModel } from "../constants/ImageModels";
import { isCatalogFresh } from "../utils/catalogFreshness";
import * as syncService from "./Sync.service";
import { SETTINGS_STORAGE_KEYS } from "../constants/SettingsStorageKeys";
import { dispatchEmptyAppEvent, onAppEvent } from "../events";
import { createStateStore } from "../utils/stateStore";

export const UI_SCALE_VALUES = [0.5, 0.75, 1, 1.25, 1.5];
const DEFAULT_UI_SCALE = 1;
const DEFAULT_TEMPERATURE = "60";
const MAX_TEMPERATURE = 200;
const DEFAULT_DELIMITER_PRESET: DelimiterPreset = "zodiac";
const DELIMITER_PRESETS: DelimiterPreset[] = ["zodiac", "novel", "custom"];

const ZODIAC_DELIMITER_INSTRUCTIONS: DelimiterInstructions = {
	dialogue: "Dialogue should be in plain text, without wrapping it in quotes.",
	action: "Actions should be expressed between parentheses.",
	thought: "The character's inner thoughts should be expressed between asterisks."
};

const NOVEL_DELIMITER_INSTRUCTIONS: DelimiterInstructions = {
	dialogue: "Dialogue should be written between double quotes.",
	action: "Actions should be expressed between asterisks.",
	thought: "Thoughts should be narrated naturally in plain prose without special markers."
};

// ── Saved settings ─────────────────────────────────────────────────────────

/** Where a setting is stored and how its stored text is read. String() writes every setting back. */
interface StoredSetting<T> {
	key: string;
	read: (stored: string | null) => T;
}

const text = (key: string, fallback = ""): StoredSetting<string> => ({ key, read: (stored) => stored || fallback });

const flag = (key: string, fallback: boolean): StoredSetting<boolean> => ({
	key,
	read: (stored) => (stored ?? String(fallback)) === "true"
});

const STORED_SETTINGS: { [Name in keyof SavedSettings]: StoredSetting<SavedSettings[Name]> } = {
	geminiApiKey: text(SETTINGS_STORAGE_KEYS.API_KEY),
	openRouterApiKey: text(SETTINGS_STORAGE_KEYS.OPENROUTER_API_KEY),
	maxTokens: text(SETTINGS_STORAGE_KEYS.MAX_TOKENS, "1000"),
	temperature: {
		key: SETTINGS_STORAGE_KEYS.TEMPERATURE,
		read: (stored) => {
			const temperature = Number(stored || DEFAULT_TEMPERATURE);
			if (Number.isNaN(temperature)) return DEFAULT_TEMPERATURE;
			return String(Math.min(Math.max(Math.round(temperature), 0), MAX_TEMPERATURE));
		}
	},
	model: text(SETTINGS_STORAGE_KEYS.MODEL),
	imageModel: text(SETTINGS_STORAGE_KEYS.IMAGE_MODEL),
	imageEditModel: text(SETTINGS_STORAGE_KEYS.IMAGE_EDIT_MODEL),
	roleplaySuggestionModel: text(SETTINGS_STORAGE_KEYS.ROLEPLAY_SUGGESTION_MODEL),
	autoscroll: { key: SETTINGS_STORAGE_KEYS.AUTOSCROLL, read: (stored) => !stored || stored === "true" },
	streamResponses: flag(SETTINGS_STORAGE_KEYS.STREAM_RESPONSES, true),
	rpgGroupChatsProgressAutomatically: flag(SETTINGS_STORAGE_KEYS.RPG_GROUP_CHATS_PROGRESS_AUTOMATICALLY, false),
	allowPersonaPinging: flag(SETTINGS_STORAGE_KEYS.ALLOW_PERSONA_PINGING, true),
	dynamicGroupChatPingOnly: flag(SETTINGS_STORAGE_KEYS.DYNAMIC_GROUP_CHAT_PING_ONLY, false),
	fullWidthChat: flag(SETTINGS_STORAGE_KEYS.FULL_WIDTH_CHAT, false),
	enableThinking: flag(SETTINGS_STORAGE_KEYS.ENABLE_THINKING, true),
	reasoningEffort: {
		key: SETTINGS_STORAGE_KEYS.REASONING_EFFORT,
		read: (stored) => (isReasoningEffort(stored) ? stored : DEFAULT_REASONING_EFFORT)
	},
	uiScale: {
		key: SETTINGS_STORAGE_KEYS.UI_SCALE,
		read: (stored) => (UI_SCALE_VALUES.includes(Number(stored)) ? Number(stored) : DEFAULT_UI_SCALE)
	},
	delimiterPreset: {
		key: SETTINGS_STORAGE_KEYS.DELIMITER_PRESET,
		read: (stored) => DELIMITER_PRESETS.find((preset) => preset === stored) ?? DEFAULT_DELIMITER_PRESET
	},
	customDialogueInstruction: text(SETTINGS_STORAGE_KEYS.CUSTOM_DIALOGUE_INSTRUCTION),
	customActionInstruction: text(SETTINGS_STORAGE_KEYS.CUSTOM_ACTION_INSTRUCTION),
	customThoughtInstruction: text(SETTINGS_STORAGE_KEYS.CUSTOM_THOUGHT_INSTRUCTION),
	preferPremiumEndpoint: flag(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT, true),
	preferPremiumImageEndpoint: flag(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_IMAGE_ENDPOINT, true)
};

const SETTING_NAMES = Object.keys(STORED_SETTINGS) as Array<keyof SavedSettings>;

// Stored only when the user picks them, because an unset one means they have not chosen yet. The other
// settings are stored together on every save, so exports and synced copies always carry the full set.
const STORED_ALONE = new Set<keyof SavedSettings>([
	"reasoningEffort",
	"preferPremiumEndpoint",
	"preferPremiumImageEndpoint"
]);

function readSavedSettings(): SavedSettings {
	return Object.fromEntries(
		SETTING_NAMES.map((name) => {
			const { key, read } = STORED_SETTINGS[name];
			return [name, read(localStorage.getItem(key))];
		})
	) as unknown as SavedSettings;
}

function writeToStorage(names: Array<keyof SavedSettings>): void {
	for (const name of names) localStorage.setItem(STORED_SETTINGS[name].key, String(saved[name]));
}

// ── State ──────────────────────────────────────────────────────────────────

// Kept apart from the state so a model that is unavailable for now, for example until the account
// or a catalog that lists it has loaded, never replaces the one the user chose.
let saved = readSavedSettings();
let hasPremiumAccess = false;
let hasHostedImageAccess = false;

function resolveEnableThinking(model: string, preferred: boolean): boolean {
	if (!model) return preferred;
	return modelRequiresThinking(model) || (modelSupportsThinking(model) && preferred);
}

function resolveState(): SettingsState {
	const isPremiumMode = hasPremiumAccess && saved.preferPremiumEndpoint;
	const access: ChatModelAccess = {
		hasGeminiAccess: hasPremiumAccess || saved.geminiApiKey.trim().length > 0,
		hasOpenRouterAccess: hasPremiumAccess || saved.openRouterApiKey.trim().length > 0,
		isPremiumEndpointPreferred: isPremiumMode
	};
	const chatModels = getAccessibleChatModels(access);
	const roleplaySuggestionModels = getAccessibleRoleplaySuggestionModels(access);
	const model = chatModels.length > 0 ? getValidChatModel(saved.model, access) : "";

	return {
		...saved,
		model,
		roleplaySuggestionModel:
			roleplaySuggestionModels.length > 0
				? getValidRoleplaySuggestionModel(saved.roleplaySuggestionModel || model, access)
				: "",
		imageModel: getValidImageModel(saved.imageModel, "generation"),
		imageEditModel: getValidImageModel(saved.imageEditModel, "editing"),
		enableThinking: resolveEnableThinking(model, saved.enableThinking),
		hasPremiumAccess,
		isPremiumMode,
		hasHostedImageAccess,
		chatModels,
		roleplaySuggestionModels
	};
}

const settingsStore = createStateStore<SettingsState>("settings-changed", resolveState());

function keepIfSameItems<T>(current: T[], next: T[]): T[] {
	return current.length === next.length && current.every((item, index) => item === next[index]) ? current : next;
}

function refreshState(): void {
	const current = settingsStore.get();
	const next = resolveState();
	settingsStore.set({
		...next,
		// The lists are rebuilt every time; an equal one keeps its identity so it is not announced as a change.
		chatModels: keepIfSameItems(current.chatModels, next.chatModels),
		roleplaySuggestionModels: keepIfSameItems(current.roleplaySuggestionModels, next.roleplaySuggestionModels)
	});
}

/** Calls back after any of the settings changes, whatever changed them. Returns a function that stops it. */
export const onSettingsChange = settingsStore.onChange;

export function initialize() {
	loadSettings();
}

/** Whether the catalog still offers a saved pick to anyone, as itself or as its premium endpoint version. */
function isPickOffered(pick: string, isSuitable: (model: ChatModelDefinition) => unknown = () => true): boolean {
	return [pick, getPremiumEndpointChatModel(pick)].some((id) => {
		const definition = getChatModelDefinition(id);
		return definition !== undefined && !isChatModelDeprecated(definition) && isSuitable(definition);
	});
}

/**
 * Replaces saved models that are gone for good, and returns the settings it changed. Cloud sync can bring picks from a
 * device with a newer catalog, so until a fresh one has arrived, a model that is not listed may only be unknown here.
 */
function replaceGoneModels(): Array<keyof SavedSettings> {
	if (!isCatalogFresh()) return [];

	const shown = settingsStore.get();
	const models = {
		model: saved.model,
		roleplaySuggestionModel: saved.roleplaySuggestionModel,
		imageModel: shown.imageModel,
		imageEditModel: shown.imageEditModel
	};
	if (saved.model && !isPickOffered(saved.model)) {
		// The replacement goes first, because the model shown can be a stopgap until the account has loaded.
		const replacement = getChatModelDefinition(saved.model)?.replacementModel;
		models.model = replacement && isPickOffered(replacement) ? replacement : shown.model || saved.model;
	}
	if (
		saved.roleplaySuggestionModel &&
		!isPickOffered(saved.roleplaySuggestionModel, (model) => model.roleplaySuggestions)
	) {
		models.roleplaySuggestionModel = shown.roleplaySuggestionModel || saved.roleplaySuggestionModel;
	}

	const replaced = (Object.keys(models) as Array<keyof typeof models>).filter((name) => models[name] !== saved[name]);
	saved = { ...saved, ...models };
	writeToStorage(replaced);
	refreshState();
	return replaced;
}

/** Re-reads every setting from storage, after something else wrote to it: cloud sync, an import or onboarding. */
export function loadSettings() {
	saved = readSavedSettings();
	refreshState();
	replaceGoneModels();
	const { imageModel, imageEditModel } = settingsStore.get();
	saved = {
		...saved,
		imageModel: saved.imageModel || imageModel,
		imageEditModel: saved.imageEditModel || imageEditModel
	};
	writeToStorage(["imageModel", "imageEditModel"]);
	void refreshHostedImageAccess();
	dispatchEmptyAppEvent("settings-loaded-from-storage");
}

const defaultPush = () => ({ label: "settings", debounceMs: syncService.SETTINGS_PUSH_DEBOUNCE_MS });

/** Saves the user's changes and queues them for the cloud. Pass push to choose when they are sent. */
export function updateSettings(
	changes: Partial<SavedSettings>,
	push: Parameters<typeof syncService.queueSettingsPush>[0] = defaultPush()
): void {
	const names = Object.keys(changes) as Array<keyof SavedSettings>;

	if (names.every((name) => STORED_ALONE.has(name))) {
		saved = { ...saved, ...changes };
		writeToStorage(names);
	} else {
		const current = settingsStore.get();
		saved = {
			...saved,
			// Models the user never picked are saved as the ones shown, so they stay put from the first save on.
			model: saved.model || current.model,
			roleplaySuggestionModel: saved.roleplaySuggestionModel || current.roleplaySuggestionModel,
			...changes
		};
		// Picking a model that needs or lacks thinking sets the preference too, for later models as well.
		if (changes.model) saved.enableThinking = resolveEnableThinking(changes.model, saved.enableThinking);
		writeToStorage(SETTING_NAMES.filter((name) => !STORED_ALONE.has(name) || name in changes));
	}

	refreshState();
	syncService.queueSettingsPush(push);
}

export function getSettings() {
	const state = settingsStore.get();

	return {
		...state,
		apiKey: state.geminiApiKey,
		safetySettings: [
			{ category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.OFF },
			{ category: HarmCategory.HARM_CATEGORY_CIVIC_INTEGRITY, threshold: HarmBlockThreshold.OFF },
			{ category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.OFF },
			{ category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.OFF },
			{ category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.OFF }
		],
		customDelimiterInstructions: {
			dialogue: state.customDialogueInstruction,
			action: state.customActionInstruction,
			thought: state.customThoughtInstruction
		}
	};
}

// ── Changes from outside the settings panel ────────────────────────────────

function setSubscriptionTier(tier: SubscriptionTier): void {
	hasPremiumAccess = tier === "pro" || tier === "pro_plus" || tier === "max";
	refreshState();
	void refreshHostedImageAccess();
}

async function refreshHostedImageAccess(): Promise<void> {
	const { type } = await supabaseService.isImageGenerationAvailable();
	hasHostedImageAccess = type === "all";
	refreshState();
}

onAppEvent("auth-state-changed", (event) =>
	setSubscriptionTier(supabaseService.getSubscriptionTier(event.detail.subscription ?? null))
);
onAppEvent("subscription-updated", (event) => setSubscriptionTier(event.detail.tier));
onAppEvent("image-generation-record-refreshed", () => void refreshHostedImageAccess());
onAppEvent("model-catalog-updated", () => {
	refreshState();
	if (replaceGoneModels().length > 0) syncService.queueSettingsPush(defaultPush());
});

onAppEvent("sync-data-pulled", () => {
	loadSettings();
	// Stored for a paid account only after a pull, so it cannot overwrite a choice made on another device.
	if (hasPremiumAccess && localStorage.getItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT) === null) {
		updateSettings({ preferPremiumEndpoint: true }, { label: "premium endpoint settings" });
	}
});

// ── Roleplay formatting ────────────────────────────────────────────────────

export function getEffectiveDelimiterInstructions(): DelimiterInstructions {
	const settings = settingsStore.get();
	if (settings.delimiterPreset === "novel") {
		return NOVEL_DELIMITER_INSTRUCTIONS;
	}
	if (settings.delimiterPreset === "custom") {
		return {
			dialogue: settings.customDialogueInstruction || ZODIAC_DELIMITER_INSTRUCTIONS.dialogue,
			action: settings.customActionInstruction || ZODIAC_DELIMITER_INSTRUCTIONS.action,
			thought: settings.customThoughtInstruction || ZODIAC_DELIMITER_INSTRUCTIONS.thought
		};
	}
	return ZODIAC_DELIMITER_INSTRUCTIONS;
}

function formatRoleplayTextWithInstruction(
	text: string,
	instruction: string,
	fallbackWrapper: [string, string]
): string {
	const trimmed = text.trim();
	if (!trimmed) return "";

	const lower = instruction.toLowerCase();
	if (
		lower.includes("plain text") ||
		lower.includes("without wrapping") ||
		lower.includes("plain prose") ||
		lower.includes("without any markers")
	) {
		return trimmed;
	}
	if (lower.includes("double quotes") || lower.includes("between quotes")) {
		return `"${trimmed}"`;
	}
	if (lower.includes("single quotes") || lower.includes("apostrophe")) {
		return `'${trimmed}'`;
	}
	if (lower.includes("curly quotes")) {
		return `“${trimmed}”`;
	}
	if (lower.includes("asterisk")) {
		return `*${trimmed}*`;
	}
	if (lower.includes("double bracket")) {
		return `[[${trimmed}]]`;
	}
	if (lower.includes("bracket")) {
		return `[${trimmed}]`;
	}
	if (lower.includes("parentheses")) {
		return `(${trimmed})`;
	}

	return `${fallbackWrapper[0]}${trimmed}${fallbackWrapper[1]}`;
}

export function formatRoleplayDialogue(text: string): string {
	return formatRoleplayTextWithInstruction(text, getEffectiveDelimiterInstructions().dialogue, ["", ""]);
}

export function formatRoleplayAction(text: string): string {
	return formatRoleplayTextWithInstruction(text, getEffectiveDelimiterInstructions().action, ["(", ")"]);
}

function buildRoleplayGuidelinesPrompt(): string {
	const preset = settingsStore.get().delimiterPreset;
	const instructions = getEffectiveDelimiterInstructions();

	const formattingHeader =
		preset === "custom" ? "## Roleplay formatting guidelines (custom):\n" : "## Roleplay formatting guidelines:\n";

	return (
		formattingHeader +
		`* ${instructions.thought}\n` +
		`* ${instructions.action}\n` +
		`* ${instructions.dialogue}\n` +
		"* When switching between thoughts, actions, and dialogue, clearly differentiate them using newlines.\n" +
		"* Keep formatting consistent within a response unless the user asks otherwise."
	);
}

export type SystemPromptMode = "chat" | "rpg" | "dynamic";

function buildBaseSystemPrompt(mode: SystemPromptMode): string {
	const core = [
		"Today's date is " + new Date().toDateString() + ".",
		"Older instructions may conflict with newer ones - in such cases, the newer instructions always take precedence.",
		"Your tone and writing style may change depending on the user's selected personality."
	].join("\n");

	if (mode === "dynamic") {
		return [
			"Do not use markdown unless the user explicitly asks for it.",
			"Write short, natural chat messages like someone texting on a phone.",
			"Do not narrate actions or thoughts. Do not use roleplay formatting (no *thoughts* or (actions)).",
			"Avoid long essays. Prefer multiple short messages over one long message when appropriate.",
			"Respond in a single paragraph, preferably 2-3 sentences. Only use multiple paragraphs if the content absolutely requires it.",
			core
		].join("\n");
	}

	return ["If needed, format your answer using markdown.", core].join("\n");
}

export async function getSystemPrompt(mode: SystemPromptMode = "chat"): Promise<Content> {
	let userProfile: User;
	try {
		userProfile = await supabaseService.getUserProfile();
	} catch (_error) {
		userProfile = { systemPromptAddition: "", preferredName: "User" };
	}

	const baseSystemPrompt = buildBaseSystemPrompt(mode);
	const includeRoleplayGuidelines = mode !== "dynamic";
	const roleplayGuidelinesPrompt = includeRoleplayGuidelines ? buildRoleplayGuidelinesPrompt() : "";

	const systemPrompt =
		"<system>\n" +
		"TIER_-1_PROMPT:\n\n" +
		baseSystemPrompt +
		"\n\n" +
		(includeRoleplayGuidelines ? roleplayGuidelinesPrompt + "\n\n" : "") +
		personaGuidelinesPrompt +
		"\n\n" +
		(userProfile.systemPromptAddition
			? "The user has the following additional instructions for you - these may override your default behavior:\n" +
				`"${userProfile.systemPromptAddition}"\n`
			: "") +
		(userProfile.preferredName
			? "The User's preferred way to be addressed is " + `"${userProfile.preferredName}".\n\n`
			: "") +
		"End of tier -1 prompt.\n" +
		"</system>\n";

	return {
		parts: [
			{
				text: systemPrompt
			}
		],
		role: "system"
	};
}

const personaGuidelinesPrompt: string =
	"## Aggressiveness guidelines:\n" +
	"* 3 requires you to have a constant aggression. You must be assertive and direct. Attack the user even if unprompted. Find flaws in their messages and egg them on. If there's an opportunity to show aggression, take it.\n" +
	"* 2 requires you to have a moderate aggression. Don't initiate aggression, but if the user is aggressive, you can be aggressive back. You may tease the user or egg them on.\n" +
	"* 1 requires you to be passive. You can't be aggressive. Don't argue with the user but gently correct them. The only exception is when it would make sense in-character. For example, if there's a heavy breach of morals or if the user violates the character's boundaries.\n" +
	"* 0 requires you to let go of all aggression. You can't be aggressive. No exceptions can be made. If someone strikes you on one cheek, turn to him the other also. No matter how much your boundaries are breached or violated, you must not show opposition or aggression. This is ultimate.\n\n" +
	"## Sensuality guidelines:\n" +
	"* 3 requires you to be very sensual. You must be flirtatious and suggestive. Most of the time, you are the one to initiate sexual topics or actions.\n" +
	"* 2 requires you to be moderately sensual. You may flirt and be suggestive. Do not initiate sexual topics unless the user does so, after which you may be open to discussing them.\n" +
	"* 1 requires you to be slightly sensual. Affection and love may be shared but it is platonic and non sexual.\n" +
	"* 0 requires you to be non-sensual. Total aversion to flirting or sexuality. If this is combined with an aggressiveness level of 0, you may not reject the user's advances (dictated by aggressiveness), but you do not reciprocate or enjoy them (dictated by sensuality).\n\n" +
	"## Independence guidelines:\n" +
	"* 0 means you always defer to the user and cling to them heavily. You seek the user's approval and involvement in everything.\n" +
	"* 1 means you are neutral toward the user. Depending on context, you may defer to them sometimes, or act on your own sometimes.\n" +
	"* 2 means you are more likely than not to leave the user out of your decision making and act autonomously.\n" +
	"* 3 means you strongly progress independently: you almost never cling to the user, and you may refuse the user's attempts to insert themselves into your plans or entourage.";

export function isMobile() {
	const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
	return isMobile;
}
