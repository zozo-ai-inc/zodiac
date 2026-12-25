/**
 * Typed custom events for cross-component communication.
 *
 * This module provides type-safe event creation and listening utilities.
 * All custom events used in the application should be defined here.
 */

import type { Session } from "@supabase/supabase-js";
import type { SubscriptionTier, UserSubscription, ImageGenerationRecord } from "../types/Supabase";
import type { User } from "../types/User";
import type { DbChat } from "../types/Chat";
import type { SettingsState } from "../types/Settings";

// ================================================================================
// EVENT DETAIL TYPES
// ================================================================================

// --- Authentication & User Events ---

export interface AuthStateChangedDetail {
	loggedIn: boolean;
	session?: Session;
	subscription?: UserSubscription | null;
	imageGenerationRecord?: ImageGenerationRecord | null;
}

/** Sent as soon as a session and its subscription are known, before profile and credit loads. */
export interface AuthSessionReadyDetail {
	session: Session;
	subscription: UserSubscription | null;
}

export interface PasswordRecoveryDetail {
	session: Session;
}

export interface ProfileUpdatedDetail {
	user?: User;
}

export interface ProfileRefreshedDetail {
	user: User;
}

export interface AccountEmailChangedDetail {
	email: string;
}

export interface OpenEmailUpdateDetail {
	currentEmail: string;
}

// --- Subscription Events ---

export interface SubscriptionUpdatedDetail {
	tier: SubscriptionTier;
}

export interface SubscriptionRefreshedDetail {
	subDetails: UserSubscription;
}

export interface ImageGenerationRecordRefreshedDetail {
	imageGenerationRecord: ImageGenerationRecord;
}

export interface InsufficientImageCreditsDetail {
	insufficient: boolean;
}

export interface ComposerAllowanceBlockedDetail {
	blocked: boolean;
	title?: string;
	text?: string;
}

// --- Generation State Events ---

export interface GenerationStateChangedDetail {
	chatId: string;
	isGenerating: boolean;
	anyGenerating: boolean;
}

// --- Chat Events ---

export interface ChatLoadedDetail {
	chat: DbChat | null;
}

export interface ComposerStateResetDetail {
	reason: "chat-switch" | "chat-cleared";
	nextChatId: string | null;
	preserveMessageText: boolean;
}

export interface OpenGroupChatEditorDetail {
	chatId: string;
}

// --- RPG Group Chat Events ---

export interface RoundStateChangedDetail {
	chatId: string;
	isUserTurn: boolean;
	currentRoundIndex: number;
	roundComplete: boolean;
	nextRoundNumber: number;
	startsNewRound?: boolean;
	nextSpeakerId?: string;
}

// --- Dynamic Group Chat Events ---

export interface GroupChatTypingChangedDetail {
	chatId: string;
	personaIds: string[];
}

// --- Model & Settings Events ---

/** Says which keys of a state store changed. Listeners read the values from the store. */
export interface StateChangedDetail<S> {
	changed: ReadonlyArray<keyof S>;
}

export type SettingsChangedDetail = StateChangedDetail<SettingsState>;

export type SettingsLoadedFromStorageDetail = Record<string, never>;

/** The catalog was refreshed: the offered and selected models are worked out again, and lists built from it rebuilt. */
export interface ModelCatalogUpdatedDetail {
	// No detail payload - listeners should read the current catalog
}

/** What the plans include, or which ones are for sale, was fetched again. */
export interface PlansUpdatedDetail {
	// No detail payload - listeners should read the current plans
}

export type SettingsPage = "api" | "chat" | "groupchat" | "image" | "personalisation" | "data";

export interface OpenSettingsDetail {
	/** Page to show once the panel is open. Omit to keep whichever page it last showed. */
	page?: SettingsPage;
}

export type AboutMenuClosedDetail = Record<string, never>;

// --- Image Mode Events ---

export interface ImageGenerationToggledDetail {
	enabled: boolean;
}

export interface ImageEditingToggledDetail {
	enabled: boolean;
}

export interface AttachImageFromChatDetail {
	file: File;
	toggleEditing: boolean;
}

// --- Attachment Events ---

export interface AttachmentRemovedDetail {
	name: string;
	size: number;
	type: string;
	lastModified: number;
	signature: string;
}

export interface AttachmentAddedDetail {
	count: number;
}

export interface HistoryImageRemovedDetail {
	// No detail payload
}

// --- Personality Form Events ---

export interface ToneExamplesSetDetail {
	toneExamples: string[];
}

export interface TagsSetDetail {
	tags: string[];
}

// Empty detail types for reset events
export interface ToneExamplesResetDetail {
	// No detail payload
}

export interface TagsResetDetail {
	// No detail payload
}

// --- Lora Events ---

export interface LoraStateChangedDetail {
	// No detail payload - listeners should query current state
}

export interface LoraListRefreshedDetail {
	removedDuplicateCount: number;
}

// --- Cloud Storage Events ---

export type CloudStatus = "idle" | "busy" | "ready" | "error" | "offline";

export interface CloudUnlockRequiredDetail {
	/** True if this is a first-time setup (no encryption material yet). */
	isFirstSetup: boolean;
	/** Optional explicit mode for consumers that need to distinguish enable vs unlock vs setup. */
	mode?: "setup" | "unlock" | "enable" | "final-download";
}

export interface CloudStateChangedDetail {
	status: CloudStatus;
	error?: string;
}

export interface CloudQuotaUpdatedDetail {
	usedBytes: number;
	quotaBytes: number;
}

/** The library moved between this device and the cloud, or the account's cloud data was deleted. */
export interface LibraryMovedDetail {
	/** Whether the library is in the cloud now. */
	enabled: boolean;
}

/** Which chat a move of the library is at. */
export interface LibraryMoveProgressDetail {
	current: number;
	total: number;
}

/** What another device changed took the place of what this one showed. */
export interface CloudChatChangedDetail {
	chatId: string;
}

/** Settings from the cloud replaced the ones on this device. */
export interface CloudSettingsAppliedDetail {
	// No detail payload
}

export interface CloudStartupSettledDetail {
	userId: string;
}

// ================================================================================
// EVENT NAME CONSTANTS
// ================================================================================

export const EventNames = {
	// Authentication & User
	AUTH_STATE_CHANGED: "auth-state-changed",
	AUTH_SESSION_READY: "auth-session-ready",
	PASSWORD_RECOVERY: "password-recovery",
	PROFILE_UPDATED: "profile-updated",
	PROFILE_REFRESHED: "profile-refreshed",
	ACCOUNT_EMAIL_CHANGED: "account-email-changed",
	OPEN_EMAIL_UPDATE: "open-email-update",

	// Subscription
	SUBSCRIPTION_UPDATED: "subscription-updated",
	SUBSCRIPTION_REFRESHED: "subscription-refreshed",
	IMAGE_GENERATION_RECORD_REFRESHED: "image-generation-record-refreshed",
	INSUFFICIENT_IMAGE_CREDITS: "insufficient-image-credits",
	COMPOSER_ALLOWANCE_BLOCKED: "composer-allowance-blocked",

	// Generation State
	GENERATION_STATE_CHANGED: "generation-state-changed",

	// Chat
	CHAT_LOADED: "chat-loaded",
	COMPOSER_STATE_RESET: "composer-state-reset",
	OPEN_GROUP_CHAT_EDITOR: "open-group-chat-editor",

	// RPG Group Chat
	ROUND_STATE_CHANGED: "round-state-changed",

	// Dynamic Group Chat
	GROUP_CHAT_TYPING_CHANGED: "group-chat-typing-changed",

	// Model & Settings
	SETTINGS_CHANGED: "settings-changed",
	SETTINGS_LOADED_FROM_STORAGE: "settings-loaded-from-storage",
	MODEL_CATALOG_UPDATED: "model-catalog-updated",
	PLANS_UPDATED: "plans-updated",
	OPEN_SETTINGS: "open-settings",
	ABOUT_MENU_CLOSED: "about-menu-closed",

	// Image Mode
	IMAGE_GENERATION_TOGGLED: "image-generation-toggled",
	IMAGE_EDITING_TOGGLED: "image-editing-toggled",
	ATTACH_IMAGE_FROM_CHAT: "attach-image-from-chat",

	// Attachments
	ATTACHMENT_REMOVED: "attachmentremoved",
	ATTACHMENT_ADDED: "attachment-added",
	HISTORY_IMAGE_REMOVED: "history-image-removed",

	// Personality Form (element-scoped, not window)
	TONE_EXAMPLES_SET: "toneExamples:set",
	TONE_EXAMPLES_RESET: "toneExamples:reset",
	TAGS_SET: "tags:set",
	TAGS_RESET: "tags:reset",

	// Lora
	LORA_STATE_CHANGED: "lora-state-changed",
	LORA_LIST_REFRESHED: "lora-list-refreshed",

	// Cloud Storage
	CLOUD_UNLOCK_REQUIRED: "cloud-unlock-required",
	CLOUD_STATE_CHANGED: "cloud-state-changed",
	CLOUD_QUOTA_UPDATED: "cloud-quota-updated",
	LIBRARY_MOVED: "library-moved",
	LIBRARY_MOVE_PROGRESS: "library-move-progress",
	CLOUD_SETTINGS_APPLIED: "cloud-settings-applied",
	CLOUD_CHAT_CHANGED: "cloud-chat-changed",
	CLOUD_PERSONAS_CHANGED: "cloud-personas-changed",
	CLOUD_STARTUP_SETTLED: "cloud-startup-settled",
	/** Something could not be uploaded and has to be tried again. */
	CLOUD_SAVE_WAITING: "cloud-save-waiting"
} as const;

export type EventName = (typeof EventNames)[keyof typeof EventNames];

// ================================================================================
// EVENT MAP (for type inference)
// ================================================================================

/**
 * Maps event names to their detail types.
 * Used for type-safe event creation and listening.
 */
export interface AppEventMap {
	// Authentication & User
	[EventNames.AUTH_STATE_CHANGED]: AuthStateChangedDetail;
	[EventNames.AUTH_SESSION_READY]: AuthSessionReadyDetail;
	[EventNames.PASSWORD_RECOVERY]: PasswordRecoveryDetail;
	[EventNames.PROFILE_UPDATED]: ProfileUpdatedDetail;
	[EventNames.PROFILE_REFRESHED]: ProfileRefreshedDetail;
	[EventNames.ACCOUNT_EMAIL_CHANGED]: AccountEmailChangedDetail;
	[EventNames.OPEN_EMAIL_UPDATE]: OpenEmailUpdateDetail;

	// Subscription
	[EventNames.SUBSCRIPTION_UPDATED]: SubscriptionUpdatedDetail;
	[EventNames.SUBSCRIPTION_REFRESHED]: SubscriptionRefreshedDetail;
	[EventNames.IMAGE_GENERATION_RECORD_REFRESHED]: ImageGenerationRecordRefreshedDetail;
	[EventNames.INSUFFICIENT_IMAGE_CREDITS]: InsufficientImageCreditsDetail;
	[EventNames.COMPOSER_ALLOWANCE_BLOCKED]: ComposerAllowanceBlockedDetail;

	// Generation State
	[EventNames.GENERATION_STATE_CHANGED]: GenerationStateChangedDetail;

	// Chat
	[EventNames.CHAT_LOADED]: ChatLoadedDetail;
	[EventNames.COMPOSER_STATE_RESET]: ComposerStateResetDetail;
	[EventNames.OPEN_GROUP_CHAT_EDITOR]: OpenGroupChatEditorDetail;

	// RPG Group Chat
	[EventNames.ROUND_STATE_CHANGED]: RoundStateChangedDetail;

	// Dynamic Group Chat
	[EventNames.GROUP_CHAT_TYPING_CHANGED]: GroupChatTypingChangedDetail;

	// Model & Settings
	[EventNames.SETTINGS_CHANGED]: SettingsChangedDetail;
	[EventNames.SETTINGS_LOADED_FROM_STORAGE]: SettingsLoadedFromStorageDetail;
	[EventNames.MODEL_CATALOG_UPDATED]: ModelCatalogUpdatedDetail;
	[EventNames.PLANS_UPDATED]: PlansUpdatedDetail;
	[EventNames.OPEN_SETTINGS]: OpenSettingsDetail;
	[EventNames.ABOUT_MENU_CLOSED]: AboutMenuClosedDetail;

	// Image Mode
	[EventNames.IMAGE_GENERATION_TOGGLED]: ImageGenerationToggledDetail;
	[EventNames.IMAGE_EDITING_TOGGLED]: ImageEditingToggledDetail;
	[EventNames.ATTACH_IMAGE_FROM_CHAT]: AttachImageFromChatDetail;

	// Attachments
	[EventNames.ATTACHMENT_REMOVED]: AttachmentRemovedDetail;
	[EventNames.ATTACHMENT_ADDED]: AttachmentAddedDetail;
	[EventNames.HISTORY_IMAGE_REMOVED]: HistoryImageRemovedDetail;

	// Personality Form
	[EventNames.TONE_EXAMPLES_SET]: ToneExamplesSetDetail;
	[EventNames.TONE_EXAMPLES_RESET]: ToneExamplesResetDetail;
	[EventNames.TAGS_SET]: TagsSetDetail;
	[EventNames.TAGS_RESET]: TagsResetDetail;

	// Lora
	[EventNames.LORA_STATE_CHANGED]: LoraStateChangedDetail;
	[EventNames.LORA_LIST_REFRESHED]: LoraListRefreshedDetail;

	// Cloud Storage
	[EventNames.CLOUD_UNLOCK_REQUIRED]: CloudUnlockRequiredDetail;
	[EventNames.CLOUD_STATE_CHANGED]: CloudStateChangedDetail;
	[EventNames.CLOUD_QUOTA_UPDATED]: CloudQuotaUpdatedDetail;
	[EventNames.LIBRARY_MOVED]: LibraryMovedDetail;
	[EventNames.LIBRARY_MOVE_PROGRESS]: LibraryMoveProgressDetail;
	[EventNames.CLOUD_SETTINGS_APPLIED]: CloudSettingsAppliedDetail;
	[EventNames.CLOUD_CHAT_CHANGED]: CloudChatChangedDetail;
	[EventNames.CLOUD_PERSONAS_CHANGED]: Record<string, never>;
	[EventNames.CLOUD_STARTUP_SETTLED]: CloudStartupSettledDetail;
	[EventNames.CLOUD_SAVE_WAITING]: Record<string, never>;
}

// ================================================================================
// TYPED EVENT CLASS
// ================================================================================

/**
 * A typed CustomEvent that ensures the detail type matches the event name.
 */
export type TypedCustomEvent<K extends keyof AppEventMap> = CustomEvent<AppEventMap[K]>;

// ================================================================================
// EVENT CREATION HELPERS
// ================================================================================

/**
 * Creates a typed CustomEvent with the correct detail type.
 *
 * @example
 * const event = createEvent('auth-state-changed', { loggedIn: true, session });
 * window.dispatchEvent(event);
 */
export function createEvent<K extends keyof AppEventMap>(
	name: K,
	detail: AppEventMap[K],
	options?: Omit<CustomEventInit<AppEventMap[K]>, "detail">
): CustomEvent<AppEventMap[K]> {
	return new CustomEvent(name, { detail, ...options });
}

/**
 * Creates an event with no detail payload.
 *
 * @example
 * const event = createEmptyEvent('lora-state-changed');
 * window.dispatchEvent(event);
 */
export function createEmptyEvent<K extends keyof AppEventMap>(
	name: K,
	options?: Omit<CustomEventInit<AppEventMap[K]>, "detail">
): CustomEvent<AppEventMap[K]> {
	return new CustomEvent(name, { detail: {} as AppEventMap[K], ...options });
}

// ================================================================================
// EVENT DISPATCHING HELPERS
// ================================================================================

/**
 * Dispatches a typed event on the window object.
 *
 * @example
 * dispatchAppEvent('generation-state-changed', { isGenerating: true });
 */
export function dispatchAppEvent<K extends keyof AppEventMap>(
	name: K,
	detail: AppEventMap[K],
	options?: Omit<CustomEventInit<AppEventMap[K]>, "detail">
): void {
	window.dispatchEvent(createEvent(name, detail, options));
}

/**
 * Dispatches an event with no detail payload on the window object.
 *
 * @example
 * dispatchEmptyAppEvent('lora-state-changed');
 */
export function dispatchEmptyAppEvent<K extends keyof AppEventMap>(
	name: K,
	options?: Omit<CustomEventInit<AppEventMap[K]>, "detail">
): void {
	window.dispatchEvent(createEmptyEvent(name, options));
}

/**
 * Dispatches a typed event on the document object.
 * Useful for events that bubble up from elements.
 *
 * @example
 * dispatchDocumentEvent('attachment-added', { count: 1 });
 */
export function dispatchDocumentEvent<K extends keyof AppEventMap>(
	name: K,
	detail: AppEventMap[K],
	options?: Omit<CustomEventInit<AppEventMap[K]>, "detail">
): void {
	document.dispatchEvent(createEvent(name, detail, { bubbles: true, ...options }));
}

/**
 * Dispatches a typed event on a specific element.
 *
 * @example
 * dispatchElementEvent(formElement, 'toneExamples:set', { toneExamples: ['hello', 'world'] });
 */
export function dispatchElementEvent<K extends keyof AppEventMap>(
	element: EventTarget,
	name: K,
	detail: AppEventMap[K],
	options?: Omit<CustomEventInit<AppEventMap[K]>, "detail">
): void {
	element.dispatchEvent(createEvent(name, detail, options));
}

// ================================================================================
// EVENT LISTENING HELPERS
// ================================================================================

/**
 * Type-safe event listener callback.
 */
export type AppEventListener<K extends keyof AppEventMap> = (event: CustomEvent<AppEventMap[K]>) => void;

/**
 * Adds a typed event listener to the window object.
 * Returns a cleanup function to remove the listener.
 *
 * @example
 * const cleanup = onAppEvent('auth-state-changed', (event) => {
 *     console.log(event.detail.loggedIn);
 * });
 * // Later: cleanup();
 */
export function onAppEvent<K extends keyof AppEventMap>(
	name: K,
	listener: AppEventListener<K>,
	options?: AddEventListenerOptions
): () => void {
	const handler = listener as EventListener;
	window.addEventListener(name, handler, options);
	return () => window.removeEventListener(name, handler, options);
}

/**
 * Adds a typed event listener to the document object.
 * Returns a cleanup function to remove the listener.
 *
 * @example
 * const cleanup = onDocumentEvent('attachment-added', (event) => {
 *     console.log(event.detail.count);
 * });
 */
export function onDocumentEvent<K extends keyof AppEventMap>(
	name: K,
	listener: AppEventListener<K>,
	options?: AddEventListenerOptions
): () => void {
	const handler = listener as EventListener;
	document.addEventListener(name, handler, options);
	return () => document.removeEventListener(name, handler, options);
}

/**
 * Adds a typed event listener to a specific element.
 * Returns a cleanup function to remove the listener.
 *
 * @example
 * const cleanup = onElementEvent(formElement, 'toneExamples:set', (event) => {
 *     console.log(event.detail.toneExamples);
 * });
 */
export function onElementEvent<K extends keyof AppEventMap>(
	element: EventTarget,
	name: K,
	listener: AppEventListener<K>,
	options?: AddEventListenerOptions
): () => void {
	const handler = listener as EventListener;
	element.addEventListener(name, handler, options);
	return () => element.removeEventListener(name, handler, options);
}

/**
 * Adds a one-time typed event listener.
 * Automatically removes itself after the first invocation.
 *
 * @example
 * onceAppEvent('auth-state-changed', (event) => {
 *     console.log('Auth state changed once:', event.detail.loggedIn);
 * });
 */
export function onceAppEvent<K extends keyof AppEventMap>(name: K, listener: AppEventListener<K>): () => void {
	return onAppEvent(name, listener, { once: true });
}

// ================================================================================
// TYPE GUARD HELPERS
// ================================================================================

/**
 * Type guard to check if an event is a specific typed app event.
 *
 * @example
 * window.addEventListener('auth-state-changed', (event) => {
 *     if (isAppEvent(event, 'auth-state-changed')) {
 *         console.log(event.detail.loggedIn); // Properly typed!
 *     }
 * });
 */
export function isAppEvent<K extends keyof AppEventMap>(event: Event, name: K): event is CustomEvent<AppEventMap[K]> {
	return event.type === name && event instanceof CustomEvent;
}

/**
 * Extracts the detail from an event with type safety.
 * Returns undefined if the event doesn't match or has no detail.
 *
 * @example
 * window.addEventListener('auth-state-changed', (event) => {
 *     const detail = getEventDetail(event, 'auth-state-changed');
 *     if (detail) {
 *         console.log(detail.loggedIn);
 *     }
 * });
 */
export function getEventDetail<K extends keyof AppEventMap>(event: Event, name: K): AppEventMap[K] | undefined {
	if (isAppEvent(event, name)) {
		return event.detail;
	}
	return undefined;
}
