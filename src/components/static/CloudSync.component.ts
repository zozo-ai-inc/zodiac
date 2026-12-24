/**
 * Cloud Sync UI component.
 *
 * Handles:
 * - First-time prompt modal (after Pro/Max subscription)
 * - Encryption password modal, for setting up, unlocking every session, turning on again and the final download
 * - The card in Settings that says where the library is and moves it
 *
 * Static component: auto-loaded at startup via import.meta.glob.
 */

import * as cloudAccount from "../../services/CloudAccount.service";
import * as mediaMigration from "../../services/CloudMediaMigration.service";
import * as cloudSettings from "../../services/CloudSettings.service";
import * as cloudStorage from "../../services/CloudStorage.service";
import * as libraryMove from "../../services/LibraryMove.service";
import { reloadLibrary, reloadLoras } from "../../services/LibraryReload.service";
import * as chatsService from "../../services/Chats.service";
import * as personalityService from "../../services/Personality.service";
import { dispatchAppEvent, onAppEvent } from "../../events";
import type { SyncStatus } from "../../events";
import { info, danger } from "../../services/Toast.service";
import { confirmDialog } from "../../utils/helpers";
import { getSubscriptionTier } from "../../services/Supabase.service";
import { startupPresentation } from "../../services/StartupPresentation.service";

// ── DOM Elements ───────────────────────────────────────────────────────────

// Sync prompt modal (first-time "Enable or Keep Local")
const syncPromptModal = document.querySelector<HTMLElement>("#sync-prompt-modal");
const btnSyncPromptEnable = document.querySelector<HTMLButtonElement>("#btn-sync-prompt-enable");
const btnSyncPromptLocal = document.querySelector<HTMLButtonElement>("#btn-sync-prompt-local");

// Encryption password modal (setup + unlock)
const syncModal = document.querySelector<HTMLElement>("#sync-modal");
const syncModalTitle = document.querySelector<HTMLElement>("#sync-modal-title");
const syncModalDescription = document.querySelector<HTMLElement>("#sync-modal-description");
const syncPasswordInput = document.querySelector<HTMLInputElement>("#sync-password");
const syncPasswordConfirm = document.querySelector<HTMLInputElement>("#sync-password-confirm");
const syncModalError = document.querySelector<HTMLElement>("#sync-modal-error");
const btnSyncConfirm = document.querySelector<HTMLButtonElement>("#btn-sync-confirm");
const btnSyncSkip = document.querySelector<HTMLButtonElement>("#btn-sync-skip");

// One-time media migration modal
const syncMediaMigrationModal = document.querySelector<HTMLElement>("#sync-media-migration-modal");
const syncMediaMigrationDescription = document.querySelector<HTMLElement>("#sync-media-migration-description");
const syncMediaMigrationProgressWrapper = document.querySelector<HTMLElement>("#sync-media-migration-progress-wrapper");
const syncMediaMigrationProgressFill = document.querySelector<HTMLElement>("#sync-media-migration-progress-fill");
const syncMediaMigrationProgressLabel = document.querySelector<HTMLElement>("#sync-media-migration-progress-label");
const syncMediaMigrationRowLabel = document.querySelector<HTMLElement>("#sync-media-migration-row-label");
const syncMediaMigrationError = document.querySelector<HTMLElement>("#sync-media-migration-error");
const btnSyncMediaMigrationStart = document.querySelector<HTMLButtonElement>("#btn-sync-media-migration-start");

// Settings page elements
const cloudSyncSection = document.querySelector<HTMLElement>("#cloud-sync-section");
const syncStatusLabel = document.querySelector<HTMLElement>("#sync-status-label");
const syncStatusIndicator = document.querySelector<HTMLElement>("#sync-status-indicator");
const syncQuota = document.querySelector<HTMLElement>("#sync-quota");
const syncQuotaFill = document.querySelector<HTMLElement>("#sync-quota-fill");
const syncQuotaLabel = document.querySelector<HTMLElement>("#sync-quota-label");
const syncLeftOnDevice = document.querySelector<HTMLElement>("#sync-left-on-device");
const syncLeftOnDeviceLabel = document.querySelector<HTMLElement>("#sync-left-on-device-label");
const btnSyncMoveLeft = document.querySelector<HTMLButtonElement>("#btn-sync-move-left");
const btnSyncMoveToCloud = document.querySelector<HTMLButtonElement>("#btn-sync-move-to-cloud");
const btnSyncUnlock = document.querySelector<HTMLButtonElement>("#btn-sync-unlock");
const btnSyncRefresh = document.querySelector<HTMLButtonElement>("#btn-sync-refresh");
const btnSyncMoveToDevice = document.querySelector<HTMLButtonElement>("#btn-sync-move-to-device");
const btnSyncDelete = document.querySelector<HTMLButtonElement>("#btn-sync-delete");
const syncUpgradeHint = document.querySelector<HTMLElement>("#sync-upgrade-hint");
const btnSyncForgotPassword = document.querySelector<HTMLButtonElement>("#btn-sync-forgot-password");

// ── State ──────────────────────────────────────────────────────────────────

/** Track current modal mode to handle confirm button correctly. */
let modalMode: "setup" | "unlock" | "enable" | "final-download" = "setup";
let syncStartupUserId: string | null = null;
let isPaid = false;
/** What this device still has of its own while the library is in the cloud. */
let leftOnDevice = { chats: 0, personas: 0 };
/** Set once the user was asked about it, so they are asked only once. */
const LEFT_ON_DEVICE_ASKED_KEY = "zodiac-left-on-device-asked";

// ── Helpers ────────────────────────────────────────────────────────────────

function showModal(el: HTMLElement | null) {
	if (!el) return;
	el.classList.remove("hidden");
}

function hideModal(el: HTMLElement | null) {
	if (!el) return;
	el.classList.add("hidden");
}

function settleSyncStartup(expectedUserId = syncStartupUserId): void {
	if (!expectedUserId || syncStartupUserId !== expectedUserId) return;
	dispatchAppEvent("sync-startup-settled", { userId: expectedUserId });
	syncStartupUserId = null;
}

function showError(msg: string) {
	if (!syncModalError) return;
	syncModalError.textContent = msg;
	syncModalError.classList.remove("hidden");
}

function clearError() {
	if (!syncModalError) return;
	syncModalError.textContent = "";
	syncModalError.classList.add("hidden");
}

function resetModalFields() {
	if (syncPasswordInput) syncPasswordInput.value = "";
	if (syncPasswordConfirm) syncPasswordConfirm.value = "";
	clearError();
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function resetMediaMigrationModalUi(): void {
	if (syncMediaMigrationDescription) {
		syncMediaMigrationDescription.textContent =
			"We need to move your older synced media to a faster storage layout. This is a one-time process. Please keep this tab open until it finishes.";
	}
	syncMediaMigrationProgressWrapper?.classList.add("hidden");
	if (syncMediaMigrationProgressFill) {
		syncMediaMigrationProgressFill.style.width = "0%";
	}
	if (syncMediaMigrationProgressLabel) {
		syncMediaMigrationProgressLabel.textContent = "Preparing…";
	}
	if (syncMediaMigrationRowLabel) {
		syncMediaMigrationRowLabel.textContent = "0 / 0 chats checked";
	}
	if (syncMediaMigrationError) {
		syncMediaMigrationError.textContent = "";
		syncMediaMigrationError.classList.add("hidden");
	}
	if (btnSyncMediaMigrationStart) {
		btnSyncMediaMigrationStart.disabled = false;
		btnSyncMediaMigrationStart.textContent = "Start Maintenance";
	}
}

function updateMediaMigrationProgress(progress: mediaMigration.LegacyMediaMigrationProgress): void {
	const { totalChats, scannedChats, message } = progress;
	const pct = totalChats > 0 ? (scannedChats / totalChats) * 100 : 100;
	if (syncMediaMigrationProgressFill) {
		syncMediaMigrationProgressFill.style.width = `${pct}%`;
	}
	if (syncMediaMigrationProgressLabel) {
		syncMediaMigrationProgressLabel.textContent = message;
	}
	if (syncMediaMigrationRowLabel) {
		syncMediaMigrationRowLabel.textContent = `${scannedChats} / ${totalChats} chats checked`;
	}
}

async function runLegacyMediaMigrationFlowIfNeeded(options?: { force?: boolean }): Promise<boolean> {
	const shouldRun = options?.force ? true : await mediaMigration.shouldRunLegacyMediaMigration();
	if (!shouldRun) {
		return true;
	}

	if (!syncMediaMigrationModal || !btnSyncMediaMigrationStart) {
		// Fallback for missing DOM: run migration directly.
		await mediaMigration.migrateLegacySyncedMediaToBlobs();
		return true;
	}

	resetMediaMigrationModalUi();
	showModal(syncMediaMigrationModal);

	return await new Promise<boolean>((resolve) => {
		const startMigration = () =>
			void (async () => {
				btnSyncMediaMigrationStart.removeEventListener("click", startMigration);
				btnSyncMediaMigrationStart.disabled = true;
				btnSyncMediaMigrationStart.textContent = "Migrating…";
				syncMediaMigrationProgressWrapper?.classList.remove("hidden");

				try {
					await mediaMigration.migrateLegacySyncedMediaToBlobs((progress) => {
						updateMediaMigrationProgress(progress);
					});

					if (syncMediaMigrationProgressFill) {
						syncMediaMigrationProgressFill.style.width = "100%";
					}
					if (syncMediaMigrationProgressLabel) {
						syncMediaMigrationProgressLabel.textContent = "Maintenance complete.";
					}
					if (syncMediaMigrationDescription) {
						syncMediaMigrationDescription.textContent =
							"All done. Your synced media now uses the optimized storage layout.";
					}

					window.setTimeout(() => {
						hideModal(syncMediaMigrationModal);
						resolve(true);
					}, 500);
				} catch (error) {
					if (syncMediaMigrationError) {
						syncMediaMigrationError.textContent = `Maintenance failed: ${error instanceof Error ? error.message : "Unknown error"}`;
						syncMediaMigrationError.classList.remove("hidden");
					}

					btnSyncMediaMigrationStart.disabled = false;
					btnSyncMediaMigrationStart.textContent = "Retry Maintenance";
					btnSyncMediaMigrationStart.addEventListener("click", startMigration, { once: true });
				}
			})();

		btnSyncMediaMigrationStart.addEventListener("click", startMigration, { once: true });
	});
}

// ── Sync Prompt Modal (first-time offer) ───────────────────────────────────

function showSyncPrompt() {
	showModal(syncPromptModal);
}

btnSyncPromptEnable?.addEventListener("click", () => {
	hideModal(syncPromptModal);
	cloudAccount.markSyncPromptSeen();
	showSetupModal();
});

btnSyncPromptLocal?.addEventListener("click", () => {
	hideModal(syncPromptModal);
	cloudAccount.markSyncPromptSeen();
	info({ title: "Data stays local", text: "You can enable cloud sync anytime from Settings → Data Management." });
	settleSyncStartup();
});

// ── Encryption Password Modal ──────────────────────────────────────────────

function hideCommonOptionalElements() {
	btnSyncForgotPassword?.classList.add("hidden");
}

function showSetupModal() {
	modalMode = "setup";
	resetModalFields();
	hideCommonOptionalElements();
	if (syncModalTitle) syncModalTitle.textContent = "Create Encryption Password";
	if (syncModalDescription)
		syncModalDescription.textContent =
			"Your chats and personas are encrypted on this device, moved to the cloud and then deleted here. You need this password every time you open them, and it cannot be recovered if lost.";
	syncPasswordConfirm?.classList.remove("hidden");
	if (btnSyncSkip) btnSyncSkip.textContent = "Cancel";
	showModal(syncModal);
}

function showUnlockModal() {
	modalMode = "unlock";
	resetModalFields();
	hideCommonOptionalElements();
	if (syncModalTitle) syncModalTitle.textContent = "Unlock Synced Data";
	if (syncModalDescription)
		syncModalDescription.textContent = "Enter your encryption password to access your synced data.";
	syncPasswordConfirm?.classList.add("hidden");
	btnSyncForgotPassword?.classList.remove("hidden");
	if (btnSyncSkip) btnSyncSkip.textContent = "Skip";
	showModal(syncModal);
}

function showEnableModal() {
	modalMode = "enable";
	resetModalFields();
	hideCommonOptionalElements();
	if (syncModalTitle) syncModalTitle.textContent = "Enter Encryption Password";
	if (syncModalDescription)
		syncModalDescription.textContent =
			"The chats and personas on this device move to the cloud and are merged with the copy that is there. Enter your encryption password to continue.";
	syncPasswordConfirm?.classList.add("hidden");
	if (btnSyncSkip) btnSyncSkip.textContent = "Cancel";
	showModal(syncModal);
}

function showFinalDownloadModal() {
	modalMode = "final-download";
	resetModalFields();
	if (syncModalTitle) syncModalTitle.textContent = "Final Cloud Sync Download";
	if (syncModalDescription)
		syncModalDescription.textContent =
			"Your subscription is no longer active. You have 7 days from when it ended to download your synced data. Enter your encryption password to restore a local copy to this device and permanently remove the encrypted cloud copy.";
	syncPasswordConfirm?.classList.add("hidden");
	btnSyncForgotPassword?.classList.remove("hidden");
	if (btnSyncSkip) btnSyncSkip.textContent = "Not now";
	showModal(syncModal);
}

btnSyncConfirm?.addEventListener(
	"click",
	() =>
		void (async () => {
			const password = syncPasswordInput?.value ?? "";

			if (!password) {
				showError("Password is required.");
				return;
			}

			if (modalMode === "setup") {
				const confirm = syncPasswordConfirm?.value ?? "";
				if (password !== confirm) {
					showError("Passwords do not match.");
					return;
				}
				if (password.length < 8) {
					showError("Password must be at least 8 characters.");
					return;
				}

				btnSyncConfirm!.disabled = true;
				btnSyncConfirm!.textContent = "Moving…";

				try {
					const result = await libraryMove.moveToCloud(password);
					if (!result.ok) {
						showError(result.message);
						return;
					}
					hideModal(syncModal);
					info({
						title: "Moved to Cloud Sync",
						text: "Your chats and personas are encrypted in the cloud and no longer stored on this device."
					});
					settleSyncStartup();
				} finally {
					btnSyncConfirm!.disabled = false;
					btnSyncConfirm!.textContent = "Confirm";
				}
			} else if (modalMode === "unlock") {
				btnSyncConfirm!.disabled = true;
				btnSyncConfirm!.textContent = "Unlocking…";

				try {
					if (!(await cloudStorage.unlock(password))) {
						showError("Incorrect password. Please try again.");
						return;
					}
					hideModal(syncModal);
					await cloudSettings.applySyncedSettingsToLocalStorage();
					await runLegacyMediaMigrationFlowIfNeeded();
					await showLibrary();
					info({
						title: "Cloud Sync unlocked",
						text: "Your chats and personas are available until you close the app."
					});
					settleSyncStartup();
				} finally {
					btnSyncConfirm!.disabled = false;
					btnSyncConfirm!.textContent = "Confirm";
				}
				await offerToMoveLeft();
			} else if (modalMode === "enable") {
				btnSyncConfirm!.disabled = true;
				btnSyncConfirm!.textContent = "Moving…";

				try {
					const result = await libraryMove.turnOnAgain(password);
					if (!result.ok) {
						showError(result.message);
						return;
					}
					hideModal(syncModal);
					info({
						title: "Moved to Cloud Sync",
						text: "Your chats and personas are encrypted in the cloud and no longer stored on this device."
					});
					settleSyncStartup();
				} finally {
					btnSyncConfirm!.disabled = false;
					btnSyncConfirm!.textContent = "Confirm";
				}
			} else if (modalMode === "final-download") {
				btnSyncConfirm!.disabled = true;
				btnSyncConfirm!.textContent = "Downloading…";

				try {
					const unlocked = await cloudStorage.unlock(password, { skipRetry: true });
					if (!unlocked) {
						showError("Incorrect password. Please try again.");
						return;
					}

					const result = await libraryMove.downloadAndDelete();
					if (!result.ok) {
						showError(result.message);
						return;
					}

					hideModal(syncModal);
					info({
						title: "Moved back to this device",
						text: "Your chats and personas were downloaded to this device and deleted from the cloud."
					});
					settleSyncStartup();
				} finally {
					btnSyncConfirm!.disabled = false;
					btnSyncConfirm!.textContent = "Confirm";
				}
			}
		})()
);

btnSyncSkip?.addEventListener("click", () => {
	hideModal(syncModal);
	resetModalFields();
	settleSyncStartup();
});

// Forgot password escape hatch (visible in unlock and final-download modes)
btnSyncForgotPassword?.addEventListener(
	"click",
	() =>
		void (async () => {
			hideModal(syncModal);

			const shouldDelete = await confirmDialog(
				"Without your encryption password, nobody can read what you have in the cloud. You can delete it to start over with a new password. This deletes every chat and persona in the cloud and cannot be undone.",
				{ okText: "Delete cloud data", danger: true }
			);
			if (!shouldDelete) {
				showModal(syncModal);
				return;
			}

			resetModalFields();
			await deleteCloudData();
			settleSyncStartup();
		})()
);

// Allow Enter key to confirm
syncPasswordInput?.addEventListener("keydown", (e) => {
	if (e.key === "Enter") btnSyncConfirm?.click();
});
syncPasswordConfirm?.addEventListener("keydown", (e) => {
	if (e.key === "Enter") btnSyncConfirm?.click();
});

// ── Settings page: where the library is ────────────────────────────────────

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function describeLeftOnDevice(): string {
	const { chats, personas } = leftOnDevice;
	return [chats && plural(chats, "chat"), personas && plural(personas, "persona")].filter(Boolean).join(" and ");
}

function updateSettingsUI(): void {
	const isOn = cloudAccount.isOnlineSyncEnabled();
	const isOpen = cloudAccount.isSyncActive();
	const hasOldCopy = !isOn && !!cloudAccount.getCachedSyncPreferences()?.encryptionSalt;

	if (syncStatusLabel) {
		if (isOpen) syncStatusLabel.textContent = "Your chats and personas are in Cloud Sync.";
		else if (isOn) syncStatusLabel.textContent = "Your chats and personas are in Cloud Sync, which is locked.";
		else if (hasOldCopy) {
			syncStatusLabel.textContent =
				"Your chats and personas are on this device. An older encrypted copy is still in the cloud.";
		} else syncStatusLabel.textContent = "Your chats and personas are on this device.";
	}
	syncQuota?.classList.toggle("hidden", !isOn);
	btnSyncMoveToCloud?.classList.toggle("hidden", isOn);
	btnSyncMoveToCloud?.toggleAttribute("disabled", !isPaid);
	btnSyncUnlock?.classList.toggle("hidden", !isOn || isOpen);
	btnSyncRefresh?.classList.toggle("hidden", !isOpen);
	btnSyncMoveToDevice?.classList.toggle("hidden", !isOpen);
	btnSyncDelete?.classList.toggle("hidden", !isOn && !hasOldCopy);
	syncUpgradeHint?.classList.toggle("hidden", isPaid);

	const left = isOpen ? describeLeftOnDevice() : "";
	syncLeftOnDevice?.classList.toggle("hidden", !left);
	if (syncLeftOnDeviceLabel) syncLeftOnDeviceLabel.textContent = `Not in Cloud Sync yet: ${left} on this device.`;
}

/** Shows the library that is in use now, after it moved, was unlocked or was closed. */
async function showLibrary(): Promise<void> {
	try {
		await reloadLibrary();
	} catch (error) {
		console.error("Could not load the library", error);
		danger({ title: "Couldn't load your chats", text: "Your chat list was left as it was. Please try again." });
	}
}

async function runWithButton(button: HTMLButtonElement, busyText: string, task: () => Promise<void>): Promise<void> {
	const label = button.innerHTML;
	button.disabled = true;
	button.textContent = busyText;
	try {
		await task();
	} finally {
		button.disabled = false;
		button.innerHTML = label;
		updateSettingsUI();
	}
}

async function countLeftOnDevice(): Promise<void> {
	leftOnDevice = { chats: 0, personas: 0 };
	if (cloudAccount.isSyncActive()) {
		leftOnDevice = await libraryMove.countLeftOnDevice().catch((error) => {
			console.error("Could not check what is left on this device", error);
			return leftOnDevice;
		});
	}
	updateSettingsUI();
}

/** Asks once. It never happens by itself, because on a shared computer the chats may be someone else's. */
async function offerToMoveLeft(): Promise<void> {
	await countLeftOnDevice();
	if (!describeLeftOnDevice() || localStorage.getItem(LEFT_ON_DEVICE_ASKED_KEY)) return;
	localStorage.setItem(LEFT_ON_DEVICE_ASKED_KEY, "true");
	const shouldMove = await confirmDialog(
		`This device still has a library of its own: ${describeLeftOnDevice()}. Move it to Cloud Sync? You can also do this later in Settings → Data Management.`,
		{ okText: "Move to Cloud Sync", cancelText: "Not now" }
	);
	if (shouldMove) await moveLeft();
}

async function moveLeft(): Promise<void> {
	const moved = describeLeftOnDevice();
	const result = await libraryMove.moveLeftToCloud();
	if (result.ok) {
		localStorage.removeItem(LEFT_ON_DEVICE_ASKED_KEY);
		info({ title: "Moved to Cloud Sync", text: `${moved} moved from this device to the cloud.` });
	} else {
		danger({ title: "Nothing was moved", text: result.message });
	}
}

async function deleteCloudData(): Promise<void> {
	const result = await libraryMove.deleteCloudData();
	if (result.ok) info({ title: "Cloud data deleted", text: "Nothing of yours is left in the cloud." });
	else danger({ title: "Error", text: result.message });
}

btnSyncMoveLeft?.addEventListener("click", () => void runWithButton(btnSyncMoveLeft, "Moving…", moveLeft));

btnSyncMoveToCloud?.addEventListener(
	"click",
	() =>
		void (async () => {
			const prefs = await cloudAccount.fetchSyncPreferences();
			if (prefs?.encryptionSalt) showEnableModal();
			else showSetupModal();
		})()
);

btnSyncUnlock?.addEventListener("click", () => (isPaid ? showUnlockModal() : showFinalDownloadModal()));

btnSyncRefresh?.addEventListener(
	"click",
	() =>
		void runWithButton(btnSyncRefresh, "Refreshing…", async () => {
			try {
				await cloudStorage.refresh();
				await chatsService.reload();
				await personalityService.reloadFromDb();
				info({ title: "Refreshed", text: "You are seeing the latest changes from all your devices." });
			} catch (error) {
				console.error("Could not refresh the library", error);
				danger({
					title: "Couldn't refresh",
					text: "Your chats could not be loaded from the cloud. Your chat list was left as it was."
				});
			}
		})
);

btnSyncMoveToDevice?.addEventListener(
	"click",
	() =>
		void (async () => {
			const shouldMove = await confirmDialog(
				"Your chats and personas are saved in this browser without encryption, and Cloud Sync is turned off on all your devices. The encrypted copy stays in the cloud until you delete it.",
				{ okText: "Move to this device" }
			);
			if (!shouldMove) return;
			await runWithButton(btnSyncMoveToDevice, "Moving…", async () => {
				const result = await libraryMove.moveToDevice();
				if (result.ok) {
					info({
						title: "Moved back to this device",
						text: "The encrypted copy is still in the cloud. You can delete it in Settings → Data Management."
					});
				} else {
					danger({ title: "Not moved", text: result.message });
				}
			});
		})()
);

btnSyncDelete?.addEventListener(
	"click",
	() =>
		void (async () => {
			const shouldDelete = await confirmDialog(
				cloudAccount.isOnlineSyncEnabled()
					? "This permanently deletes every chat and persona in the cloud, and your encryption password. They are not stored on this device. To keep them, cancel and move them back to this device first."
					: "This permanently deletes the encrypted copy in the cloud, and your encryption password. The chats and personas on this device stay.",
				{ okText: "Delete cloud data", danger: true }
			);
			if (shouldDelete) await runWithButton(btnSyncDelete, "Deleting…", deleteCloudData);
		})()
);

// ── Quota display ──────────────────────────────────────────────────────────

function updateQuotaUI(usedBytes: number, quotaBytes: number) {
	if (!syncQuotaFill || !syncQuotaLabel) return;
	const pct = quotaBytes > 0 ? Math.min(100, (usedBytes / quotaBytes) * 100) : 0;
	syncQuotaFill.style.width = `${pct}%`;
	syncQuotaLabel.textContent = `${formatBytes(usedBytes)} / ${formatBytes(quotaBytes)}`;
}

// ── Sync status indicator ──────────────────────────────────────────────────

function updateStatusIndicator(status: SyncStatus) {
	if (!syncStatusIndicator) return;

	syncStatusIndicator.className = "sync-status-dot";
	switch (status) {
		case "idle":
			syncStatusIndicator.classList.add("sync-status-idle");
			break;
		case "syncing":
			syncStatusIndicator.classList.add("sync-status-syncing");
			break;
		case "synced":
			syncStatusIndicator.classList.add("sync-status-synced");
			break;
		case "error":
			syncStatusIndicator.classList.add("sync-status-error");
			break;
		case "offline":
			syncStatusIndicator.classList.add("sync-status-offline");
			break;
	}
}

// ── Event Listeners ────────────────────────────────────────────────────────

// Signed out: hide sync section, reset state
onAppEvent(
	"auth-state-changed",
	(event) =>
		void (async () => {
			if (event.detail.loggedIn) return;
			if (startupPresentation.migrationActive) await startupPresentation.ready;
			syncStartupUserId = null;
			cloudSyncSection?.classList.add("hidden");
			const wasInCloud = cloudAccount.isOnlineSyncEnabled();
			cloudStorage.leaveAccount();
			if (wasInCloud) await showLibrary();
		})()
);

// Session ready: show/hide sync section by tier and run the startup check.
// This fires before the profile and credit loads so the unlock modal is not held behind them.
onAppEvent(
	"auth-session-ready",
	(event) =>
		void (async () => {
			const { session, subscription } = event.detail;
			if (startupPresentation.migrationActive) await startupPresentation.ready;

			const startupUserId = session.user.id;
			// Supabase can emit the same authenticated session again while its first
			// startup check is still loading. Keep one unlock flow active per user so
			// a slower duplicate cannot reopen the modal after the user dismisses it.
			if (syncStartupUserId === startupUserId) return;
			syncStartupUserId = startupUserId;

			const tier = getSubscriptionTier(subscription);
			isPaid = tier === "pro" || tier === "pro_plus" || tier === "max";

			try {
				const prefs = await cloudAccount.fetchSyncPreferences();
				cloudSyncSection?.classList.remove("hidden");
				updateSettingsUI();
				if (prefs?.syncEnabled) {
					// The quota bar is not part of the startup decision, so let it load in the background.
					cloudAccount
						.fetchSyncQuota()
						.catch((error) => console.error("Cloud sync quota fetch failed:", error));
				}

				// Onboarding owns its cloud-sync flow and remains the presentation blocker.
				const onboardingCompleted = localStorage.getItem("onboardingCompleted") === "true";
				if (!onboardingCompleted) {
					settleSyncStartup(startupUserId);
					return;
				}

				const result = cloudAccount.checkSyncOnLogin(subscription, prefs);
				if (result === "ready") settleSyncStartup(startupUserId);
			} catch (error) {
				console.error("Cloud sync startup check failed:", error);
				settleSyncStartup(startupUserId);
			}
		})()
);

// Sync unlock required: show appropriate modal
onAppEvent(
	"sync-unlock-required",
	(event) =>
		void (async () => {
			const { isFirstSetup, mode } = event.detail;
			const resolvedMode = mode ?? (isFirstSetup ? "setup" : "unlock");

			if (resolvedMode === "setup") {
				showSyncPrompt();
				return;
			}

			if (resolvedMode === "enable") {
				const shouldEnable = await confirmDialog(
					"Cloud sync is turned off, but an encrypted copy of your chats and personas is still in the cloud. Do you want to turn it on again?",
					{
						okText: "Turn on",
						cancelText: "Not now"
					}
				);

				if (shouldEnable) {
					showEnableModal();
				} else {
					info({
						title: "Cloud sync stays off",
						text: "You can turn it on anytime in Settings → Data Management."
					});
					settleSyncStartup();
				}
				return;
			}

			if (resolvedMode === "final-download") {
				showFinalDownloadModal();
				return;
			}

			showUnlockModal();
		})()
);

// Sync state changed: update indicator
onAppEvent("sync-state-changed", (event) => {
	updateStatusIndicator(event.detail.status);
	updateSettingsUI();
});

// Quota updated: update progress bar
onAppEvent("sync-quota-updated", (event) => {
	updateQuotaUI(event.detail.usedBytes, event.detail.quotaBytes);
});

// Settings from the cloud replaced the ones on this device. Settings.service.ts reads the rest itself.
onAppEvent("sync-data-pulled", () => void reloadLoras());

// The library moved, or the account's cloud data was deleted
onAppEvent(
	"sync-setup-complete",
	(event) =>
		void (async () => {
			updateSettingsUI();
			if (event.detail.enabled) void cloudAccount.fetchSyncQuota();
			await showLibrary();
			await countLeftOnDevice();
		})()
);

onAppEvent("subscription-updated", (event) => {
	const { tier } = event.detail;
	isPaid = tier === "pro" || tier === "pro_plus" || tier === "max";
	cloudSyncSection?.classList.remove("hidden");
	updateSettingsUI();
});
