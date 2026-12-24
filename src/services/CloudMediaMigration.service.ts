/** The one-time move of large media out of synced messages and into encrypted storage. */

import { SETTINGS_STORAGE_KEYS } from "../constants/SettingsStorageKeys";
import type { ChatMessage } from "../types/ChatMessage";
import { base64Size } from "../utils/messageContent";
import * as blobStore from "./BlobStore.service";
import { fetchSyncQuota, isSyncActive } from "./CloudAccount.service";
import * as cloudChats from "./CloudChats.service";
import { applySyncedSettingsToLocalStorage, pushCurrentSettings } from "./CloudSettings.service";

export interface LegacyMediaMigrationProgress {
	totalChats: number;
	scannedChats: number;
	message: string;
}

const LEGACY_MEDIA_MIGRATION_COMPLETION_VALUE = "true";

function isLegacyMediaMigrationMarkedComplete(): boolean {
	return (
		localStorage.getItem(SETTINGS_STORAGE_KEYS.CLOUD_MEDIA_MIGRATION_V1_DONE) ===
		LEGACY_MEDIA_MIGRATION_COMPLETION_VALUE
	);
}

function markLegacyMediaMigrationCompleteLocally(): void {
	localStorage.setItem(SETTINGS_STORAGE_KEYS.CLOUD_MEDIA_MIGRATION_V1_DONE, LEGACY_MEDIA_MIGRATION_COMPLETION_VALUE);
}

export async function hasCompletedLegacyMediaMigration(): Promise<boolean> {
	if (isLegacyMediaMigrationMarkedComplete()) {
		return true;
	}

	// If this flag came from another device via synced settings, apply it once
	// before deciding whether to show the migration modal.
	await applySyncedSettingsToLocalStorage();
	return isLegacyMediaMigrationMarkedComplete();
}

function hasInlineMediaAboveThreshold(message: ChatMessage): boolean {
	return message.content.some((part) => {
		if ("signature" in part && typeof part.signature === "string") {
			if (part.signature.length > blobStore.BLOB_SIZE_THRESHOLD) return true;
		}
		if (part.type === "image") {
			return typeof part.data === "string" && base64Size(part.data) > blobStore.BLOB_SIZE_THRESHOLD;
		}
		return part.type === "file" && part.data instanceof Blob && part.data.size > blobStore.BLOB_SIZE_THRESHOLD;
	});
}

export async function shouldRunLegacyMediaMigration(): Promise<boolean> {
	if (!isSyncActive()) return false;
	return !(await hasCompletedLegacyMediaMigration());
}

/** Moves large media that is still inside synced messages into encrypted storage, by saving those messages again. */
export async function migrateLegacySyncedMediaToBlobs(
	onProgress?: (progress: LegacyMediaMigrationProgress) => void
): Promise<void> {
	if (!isSyncActive()) {
		throw new Error("Cloud sync is not active. Unlock sync before running migration.");
	}
	const chats = await cloudChats.listChats();
	if (!chats) throw new Error("Failed to read synced chats for migration.");

	let failedChats = 0;
	for (const [index, chat] of chats.entries()) {
		onProgress?.({
			totalChats: chats.length,
			scannedChats: index,
			message: `Checking chat ${index + 1} / ${chats.length}…`
		});
		try {
			const { messages } = await cloudChats.loadMessages(chat.id);
			const oversized = messages.filter(hasInlineMediaAboveThreshold);
			if (oversized.length === 0) continue;
			const edit = oversized.map(({ id }) => ({
				id,
				change: (message: ChatMessage) => message,
				onNewerVersion: true
			}));
			const { messages: saved } = await cloudChats.changeChat(chat.id, { edit }, messages, { details: null });
			// Media that could not be uploaded is saved inside its message again.
			if (saved.some(hasInlineMediaAboveThreshold)) failedChats++;
		} catch (error) {
			console.error(`Legacy media migration failed for chat ${chat.id}`, error);
			failedChats++;
		}
	}
	if (failedChats > 0) {
		throw new Error(`Migration completed with ${failedChats} failed chat(s). Please retry.`);
	}

	markLegacyMediaMigrationCompleteLocally();
	await pushCurrentSettings();
	await fetchSyncQuota();
	onProgress?.({ totalChats: chats.length, scannedChats: chats.length, message: "Migration complete." });
}
