/**
 * Cloud Storage UI component.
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
import { getStorage } from "../../services/Storage.service";
import * as libraryMove from "../../services/LibraryMove.service";
import { reloadLibrary, reloadLoras } from "../../services/LibraryReload.service";
import * as chatsService from "../../services/Chats.service";
import * as personalityService from "../../services/Personality.service";
import { dispatchAppEvent, onAppEvent } from "../../events";
import type { CloudStatus } from "../../events";
import { info, danger } from "../../services/Toast.service";
import { confirmDialog } from "../../utils/helpers";
import { getSubscriptionTier } from "../../services/Supabase.service";
import { startupPresentation } from "../../services/StartupPresentation.service";

// ── DOM Elements ───────────────────────────────────────────────────────────

// Prompt modal (first-time offer)
const cloudPromptModal = document.querySelector<HTMLElement>("#cloud-storage-prompt-modal");
const btnCloudPromptEnable = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-prompt-enable");
const btnCloudPromptLocal = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-prompt-local");

// Encryption password modal (setup + unlock)
const cloudModal = document.querySelector<HTMLElement>("#cloud-storage-modal");
const cloudModalTitle = document.querySelector<HTMLElement>("#cloud-storage-modal-title");
const cloudModalDescription = document.querySelector<HTMLElement>("#cloud-storage-modal-description");
const cloudPasswordInput = document.querySelector<HTMLInputElement>("#cloud-storage-password");
const cloudPasswordConfirm = document.querySelector<HTMLInputElement>("#cloud-storage-password-confirm");
const cloudModalError = document.querySelector<HTMLElement>("#cloud-storage-modal-error");
const btnCloudConfirm = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-confirm");
const btnCloudSkip = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-skip");

// One-time media migration modal
const cloudMediaMigrationModal = document.querySelector<HTMLElement>("#cloud-storage-media-migration-modal");
const cloudMediaMigrationDescription = document.querySelector<HTMLElement>(
	"#cloud-storage-media-migration-description"
);
const cloudMediaMigrationProgressWrapper = document.querySelector<HTMLElement>(
	"#cloud-storage-media-migration-progress-wrapper"
);
const cloudMediaMigrationProgressFill = document.querySelector<HTMLElement>(
	"#cloud-storage-media-migration-progress-fill"
);
const cloudMediaMigrationProgressLabel = document.querySelector<HTMLElement>(
	"#cloud-storage-media-migration-progress-label"
);
const cloudMediaMigrationRowLabel = document.querySelector<HTMLElement>("#cloud-storage-media-migration-row-label");
const cloudMediaMigrationError = document.querySelector<HTMLElement>("#cloud-storage-media-migration-error");
const btnCloudMediaMigrationStart = document.querySelector<HTMLButtonElement>(
	"#btn-cloud-storage-media-migration-start"
);

// Settings page elements
const cloudStorageSection = document.querySelector<HTMLElement>("#cloud-storage-section");
const cloudStatusLabel = document.querySelector<HTMLElement>("#cloud-storage-status-label");
const cloudStatusIndicator = document.querySelector<HTMLElement>("#cloud-storage-status-indicator");
const cloudQuota = document.querySelector<HTMLElement>("#cloud-storage-quota");
const cloudQuotaFill = document.querySelector<HTMLElement>("#cloud-storage-quota-fill");
const cloudQuotaLabel = document.querySelector<HTMLElement>("#cloud-storage-quota-label");
const cloudLeftOnDevice = document.querySelector<HTMLElement>("#cloud-storage-left-on-device");
const cloudLeftOnDeviceLabel = document.querySelector<HTMLElement>("#cloud-storage-left-on-device-label");
const btnCloudMoveLeft = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-move-left");
const btnCloudMoveToCloud = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-move-to-cloud");
const btnCloudUnlock = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-unlock");
const btnCloudRefresh = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-refresh");
const btnCloudMoveToDevice = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-move-to-device");
const btnCloudDelete = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-delete");
const cloudUpgradeHint = document.querySelector<HTMLElement>("#cloud-storage-upgrade-hint");
const btnCloudForgotPassword = document.querySelector<HTMLButtonElement>("#btn-cloud-storage-forgot-password");

// ── State ──────────────────────────────────────────────────────────────────

/** Track current modal mode to handle confirm button correctly. */
let modalMode: "setup" | "unlock" | "enable" | "final-download" = "setup";
let cloudStartupUserId: string | null = null;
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

function settleCloudStartup(expectedUserId = cloudStartupUserId): void {
	if (!expectedUserId || cloudStartupUserId !== expectedUserId) return;
	dispatchAppEvent("cloud-startup-settled", { userId: expectedUserId });
	cloudStartupUserId = null;
}

function showError(msg: string) {
	if (!cloudModalError) return;
	cloudModalError.textContent = msg;
	cloudModalError.classList.remove("hidden");
}

function clearError() {
	if (!cloudModalError) return;
	cloudModalError.textContent = "";
	cloudModalError.classList.add("hidden");
}

function resetModalFields() {
	if (cloudPasswordInput) cloudPasswordInput.value = "";
	if (cloudPasswordConfirm) cloudPasswordConfirm.value = "";
	clearError();
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function resetMediaMigrationModalUi(): void {
	if (cloudMediaMigrationDescription) {
		cloudMediaMigrationDescription.textContent =
			"We need to move your older media in the cloud to a faster storage layout. This is a one-time process. Please keep this tab open until it finishes.";
	}
	cloudMediaMigrationProgressWrapper?.classList.add("hidden");
	if (cloudMediaMigrationProgressFill) {
		cloudMediaMigrationProgressFill.style.width = "0%";
	}
	if (cloudMediaMigrationProgressLabel) {
		cloudMediaMigrationProgressLabel.textContent = "Preparing…";
	}
	if (cloudMediaMigrationRowLabel) {
		cloudMediaMigrationRowLabel.textContent = "0 / 0 chats checked";
	}
	if (cloudMediaMigrationError) {
		cloudMediaMigrationError.textContent = "";
		cloudMediaMigrationError.classList.add("hidden");
	}
	if (btnCloudMediaMigrationStart) {
		btnCloudMediaMigrationStart.disabled = false;
		btnCloudMediaMigrationStart.textContent = "Start Maintenance";
	}
}

function updateMediaMigrationProgress(progress: mediaMigration.LegacyMediaMigrationProgress): void {
	const { totalChats, scannedChats, message } = progress;
	const pct = totalChats > 0 ? (scannedChats / totalChats) * 100 : 100;
	if (cloudMediaMigrationProgressFill) {
		cloudMediaMigrationProgressFill.style.width = `${pct}%`;
	}
	if (cloudMediaMigrationProgressLabel) {
		cloudMediaMigrationProgressLabel.textContent = message;
	}
	if (cloudMediaMigrationRowLabel) {
		cloudMediaMigrationRowLabel.textContent = `${scannedChats} / ${totalChats} chats checked`;
	}
}

async function runLegacyMediaMigrationFlowIfNeeded(options?: { force?: boolean }): Promise<boolean> {
	const shouldRun = options?.force ? true : await mediaMigration.shouldRunLegacyMediaMigration();
	if (!shouldRun) {
		return true;
	}

	if (!cloudMediaMigrationModal || !btnCloudMediaMigrationStart) {
		// Fallback for missing DOM: run migration directly.
		await mediaMigration.migrateLegacyMediaToBlobs();
		return true;
	}

	resetMediaMigrationModalUi();
	showModal(cloudMediaMigrationModal);

	return await new Promise<boolean>((resolve) => {
		const startMigration = () =>
			void (async () => {
				btnCloudMediaMigrationStart.removeEventListener("click", startMigration);
				btnCloudMediaMigrationStart.disabled = true;
				btnCloudMediaMigrationStart.textContent = "Migrating…";
				cloudMediaMigrationProgressWrapper?.classList.remove("hidden");

				try {
					await mediaMigration.migrateLegacyMediaToBlobs((progress) => {
						updateMediaMigrationProgress(progress);
					});

					if (cloudMediaMigrationProgressFill) {
						cloudMediaMigrationProgressFill.style.width = "100%";
					}
					if (cloudMediaMigrationProgressLabel) {
						cloudMediaMigrationProgressLabel.textContent = "Maintenance complete.";
					}
					if (cloudMediaMigrationDescription) {
						cloudMediaMigrationDescription.textContent =
							"All done. Your media in the cloud now uses the faster storage layout.";
					}

					window.setTimeout(() => {
						hideModal(cloudMediaMigrationModal);
						resolve(true);
					}, 500);
				} catch (error) {
					if (cloudMediaMigrationError) {
						cloudMediaMigrationError.textContent = `Maintenance failed: ${error instanceof Error ? error.message : "Unknown error"}`;
						cloudMediaMigrationError.classList.remove("hidden");
					}

					btnCloudMediaMigrationStart.disabled = false;
					btnCloudMediaMigrationStart.textContent = "Retry Maintenance";
					btnCloudMediaMigrationStart.addEventListener("click", startMigration, { once: true });
				}
			})();

		btnCloudMediaMigrationStart.addEventListener("click", startMigration, { once: true });
	});
}

// ── Prompt modal (first-time offer) ────────────────────────────────────────

function showCloudPrompt() {
	showModal(cloudPromptModal);
}

btnCloudPromptEnable?.addEventListener("click", () => {
	hideModal(cloudPromptModal);
	cloudAccount.markCloudPromptSeen();
	showSetupModal();
});

btnCloudPromptLocal?.addEventListener("click", () => {
	hideModal(cloudPromptModal);
	cloudAccount.markCloudPromptSeen();
	info({
		title: "Your chats stay on this device",
		text: "You can move them to Cloud Storage anytime in Settings → Data Management."
	});
	settleCloudStartup();
});

// ── Encryption Password Modal ──────────────────────────────────────────────

function hideCommonOptionalElements() {
	btnCloudForgotPassword?.classList.add("hidden");
}

function showSetupModal() {
	modalMode = "setup";
	resetModalFields();
	hideCommonOptionalElements();
	if (cloudModalTitle) cloudModalTitle.textContent = "Create Encryption Password";
	if (cloudModalDescription)
		cloudModalDescription.textContent =
			"Your chats and personas are encrypted on this device, moved to the cloud and then deleted here. You need this password every time you open them, and it cannot be recovered if lost.";
	cloudPasswordConfirm?.classList.remove("hidden");
	if (btnCloudSkip) btnCloudSkip.textContent = "Cancel";
	showModal(cloudModal);
}

function showUnlockModal() {
	modalMode = "unlock";
	resetModalFields();
	hideCommonOptionalElements();
	if (cloudModalTitle) cloudModalTitle.textContent = "Unlock Cloud Storage";
	if (cloudModalDescription)
		cloudModalDescription.textContent = "Enter your encryption password to open your chats and personas.";
	cloudPasswordConfirm?.classList.add("hidden");
	btnCloudForgotPassword?.classList.remove("hidden");
	if (btnCloudSkip) btnCloudSkip.textContent = "Skip";
	showModal(cloudModal);
}

function showEnableModal() {
	modalMode = "enable";
	resetModalFields();
	hideCommonOptionalElements();
	if (cloudModalTitle) cloudModalTitle.textContent = "Enter Encryption Password";
	if (cloudModalDescription)
		cloudModalDescription.textContent =
			"The chats and personas on this device move to the cloud and are merged with the copy that is there. Chats and personas you deleted on this device since moving back can return, because the cloud still has its copy. Enter your encryption password to continue.";
	cloudPasswordConfirm?.classList.add("hidden");
	if (btnCloudSkip) btnCloudSkip.textContent = "Cancel";
	showModal(cloudModal);
}

function showFinalDownloadModal() {
	modalMode = "final-download";
	resetModalFields();
	if (cloudModalTitle) cloudModalTitle.textContent = "Final download from Cloud Storage";
	if (cloudModalDescription)
		cloudModalDescription.textContent =
			"Your subscription is no longer active. You have 7 days from when it ended to download what you have in Cloud Storage. Enter your encryption password to move your chats and personas back to this device and permanently delete them from the cloud.";
	cloudPasswordConfirm?.classList.add("hidden");
	btnCloudForgotPassword?.classList.remove("hidden");
	if (btnCloudSkip) btnCloudSkip.textContent = "Not now";
	showModal(cloudModal);
}

btnCloudConfirm?.addEventListener(
	"click",
	() =>
		void (async () => {
			const password = cloudPasswordInput?.value ?? "";

			if (!password) {
				showError("Password is required.");
				return;
			}

			if (modalMode === "setup") {
				const confirm = cloudPasswordConfirm?.value ?? "";
				if (password !== confirm) {
					showError("Passwords do not match.");
					return;
				}
				if (password.length < 8) {
					showError("Password must be at least 8 characters.");
					return;
				}

				btnCloudConfirm!.disabled = true;
				btnCloudConfirm!.textContent = "Moving…";

				try {
					const result = await libraryMove.moveToCloud(password);
					if (!result.ok) {
						showError(result.message);
						return;
					}
					hideModal(cloudModal);
					info({
						title: "Moved to Cloud Storage",
						text: "Your chats and personas are encrypted in the cloud and no longer stored on this device."
					});
					settleCloudStartup();
				} finally {
					btnCloudConfirm!.disabled = false;
					btnCloudConfirm!.textContent = "Confirm";
				}
			} else if (modalMode === "unlock") {
				btnCloudConfirm!.disabled = true;
				btnCloudConfirm!.textContent = "Unlocking…";

				try {
					if (!(await cloudStorage.unlock(password))) {
						if (cloudAccount.isCloudStorageOn()) {
							showError("Incorrect password. Please try again.");
							return;
						}
						hideModal(cloudModal);
						await showLibrary();
						info({
							title: "Your library moved",
							text: "Your chats and personas are not in Cloud Storage any more, so there is nothing to unlock."
						});
						settleCloudStartup();
						return;
					}
					hideModal(cloudModal);
					await cloudSettings.applySyncedSettingsToLocalStorage();
					await runLegacyMediaMigrationFlowIfNeeded();
					await showLibrary();
					info({
						title: "Cloud Storage unlocked",
						text: "Your chats and personas are available until you close the app."
					});
					settleCloudStartup();
				} finally {
					btnCloudConfirm!.disabled = false;
					btnCloudConfirm!.textContent = "Confirm";
				}
				await offerToMoveLeft();
			} else if (modalMode === "enable") {
				btnCloudConfirm!.disabled = true;
				btnCloudConfirm!.textContent = "Moving…";

				try {
					const result = await libraryMove.turnOnAgain(password);
					if (!result.ok) {
						showError(result.message);
						return;
					}
					hideModal(cloudModal);
					info({
						title: "Moved to Cloud Storage",
						text: "Your chats and personas are encrypted in the cloud and no longer stored on this device."
					});
					settleCloudStartup();
				} finally {
					btnCloudConfirm!.disabled = false;
					btnCloudConfirm!.textContent = "Confirm";
				}
			} else if (modalMode === "final-download") {
				btnCloudConfirm!.disabled = true;
				btnCloudConfirm!.textContent = "Downloading…";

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

					hideModal(cloudModal);
					info({
						title: "Moved back to this device",
						text: "Your chats and personas were downloaded to this device and deleted from the cloud."
					});
					settleCloudStartup();
				} finally {
					btnCloudConfirm!.disabled = false;
					btnCloudConfirm!.textContent = "Confirm";
				}
			}
		})()
);

btnCloudSkip?.addEventListener("click", () => {
	hideModal(cloudModal);
	resetModalFields();
	settleCloudStartup();
});

// Forgot password escape hatch (visible in unlock and final-download modes)
btnCloudForgotPassword?.addEventListener(
	"click",
	() =>
		void (async () => {
			hideModal(cloudModal);

			const shouldDelete = await confirmDialog(
				"Without your encryption password, nobody can read what you have in the cloud. You can delete it to start over with a new password. This deletes every chat and persona in the cloud and cannot be undone.",
				{ okText: "Delete cloud data", danger: true }
			);
			if (!shouldDelete) {
				showModal(cloudModal);
				return;
			}

			resetModalFields();
			await deleteCloudData();
			settleCloudStartup();
		})()
);

// Allow Enter key to confirm
cloudPasswordInput?.addEventListener("keydown", (e) => {
	if (e.key === "Enter") btnCloudConfirm?.click();
});
cloudPasswordConfirm?.addEventListener("keydown", (e) => {
	if (e.key === "Enter") btnCloudConfirm?.click();
});

// ── Settings page: where the library is ────────────────────────────────────

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function describeLeftOnDevice(): string {
	const { chats, personas } = leftOnDevice;
	return [chats && plural(chats, "chat"), personas && plural(personas, "persona")].filter(Boolean).join(" and ");
}

function updateSettingsUI(): void {
	const isOn = cloudAccount.isCloudStorageOn();
	const isOpen = cloudAccount.isCloudStorageOpen();
	const hasOldCopy = !isOn && !!cloudAccount.getCachedCloudPreferences()?.encryptionSalt;

	if (cloudStatusLabel) {
		if (isOpen) cloudStatusLabel.textContent = "Your chats and personas are in Cloud Storage.";
		else if (isOn) cloudStatusLabel.textContent = "Your chats and personas are in Cloud Storage, which is locked.";
		else if (hasOldCopy) {
			cloudStatusLabel.textContent =
				"Your chats and personas are on this device. An older encrypted copy is still in the cloud.";
		} else cloudStatusLabel.textContent = "Your chats and personas are on this device.";
	}
	cloudQuota?.classList.toggle("hidden", !isOn);
	btnCloudMoveToCloud?.classList.toggle("hidden", isOn);
	btnCloudMoveToCloud?.toggleAttribute("disabled", !isPaid);
	btnCloudUnlock?.classList.toggle("hidden", !isOn || isOpen);
	btnCloudRefresh?.classList.toggle("hidden", !isOpen);
	btnCloudMoveToDevice?.classList.toggle("hidden", !isOpen);
	btnCloudDelete?.classList.toggle("hidden", !isOn && !hasOldCopy);
	cloudUpgradeHint?.classList.toggle("hidden", isPaid);

	const left = isOpen && isPaid ? describeLeftOnDevice() : "";
	cloudLeftOnDevice?.classList.toggle("hidden", !left);
	if (cloudLeftOnDeviceLabel)
		cloudLeftOnDeviceLabel.textContent = `Not in Cloud Storage yet: ${left} on this device.`;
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
	if (cloudAccount.isCloudStorageOpen()) {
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
		`This device still has a library of its own: ${describeLeftOnDevice()}. Move it to Cloud Storage? You can also do this later in Settings → Data Management.`,
		{ okText: "Move to Cloud Storage", cancelText: "Not now" }
	);
	if (shouldMove) await moveLeft();
}

async function moveLeft(): Promise<void> {
	const moved = describeLeftOnDevice();
	const result = await libraryMove.moveLeftToCloud();
	if (result.ok) {
		localStorage.removeItem(LEFT_ON_DEVICE_ASKED_KEY);
		info({ title: "Moved to Cloud Storage", text: `${moved} moved from this device to the cloud.` });
	} else {
		danger({ title: "Nothing was moved", text: result.message });
	}
}

async function deleteCloudData(): Promise<void> {
	const result = await libraryMove.deleteCloudData();
	if (result.ok) info({ title: "Cloud data deleted", text: "Nothing of yours is left in the cloud." });
	else danger({ title: "Error", text: result.message });
}

btnCloudMoveLeft?.addEventListener("click", () => void runWithButton(btnCloudMoveLeft, "Moving…", moveLeft));

btnCloudMoveToCloud?.addEventListener(
	"click",
	() =>
		void (async () => {
			const prefs = await cloudAccount.fetchCloudPreferences();
			if (prefs?.isOn) {
				// Another device turned it on since. What is on this one can be moved after unlocking.
				await showLibrary();
				showUnlockModal();
			} else if (prefs?.encryptionSalt) showEnableModal();
			else showSetupModal();
		})()
);

btnCloudUnlock?.addEventListener("click", () => (isPaid ? showUnlockModal() : showFinalDownloadModal()));

btnCloudRefresh?.addEventListener(
	"click",
	() =>
		void runWithButton(btnCloudRefresh, "Refreshing…", async () => {
			try {
				const hasLeft = await libraryMove.followMovedLibrary();
				if (hasLeft) {
					dispatchAppEvent("library-moved", { enabled: false });
				} else {
					await cloudStorage.refresh();
					await chatsService.reload();
					await personalityService.reloadFromDb();
					info({ title: "Refreshed", text: "You are seeing the latest changes from all your devices." });
				}
				await countLeftOnDevice();
			} catch (error) {
				console.error("Could not refresh the library", error);
				danger({
					title: "Couldn't refresh",
					text: "Your chats could not be loaded from the cloud. Your chat list was left as it was."
				});
			}
		})
);

btnCloudMoveToDevice?.addEventListener(
	"click",
	() =>
		void (async () => {
			// Without a plan, the cloud cannot be read any more once it is off.
			if (!isPaid) {
				showFinalDownloadModal();
				return;
			}
			const shouldMove = await confirmDialog(
				"Your chats and personas are saved in this browser without encryption, and Cloud Storage is turned off on all your devices. The encrypted copy stays in the cloud until you delete it.",
				{ okText: "Move to this device" }
			);
			if (!shouldMove) return;
			await runWithButton(btnCloudMoveToDevice, "Moving…", async () => {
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

btnCloudDelete?.addEventListener(
	"click",
	() =>
		void (async () => {
			const shouldDelete = await confirmDialog(
				cloudAccount.isCloudStorageOn()
					? "This permanently deletes every chat and persona in the cloud, and your encryption password. They are not stored on this device. To keep them, cancel and move them back to this device first."
					: "This permanently deletes the encrypted copy in the cloud, and your encryption password. The chats and personas on this device stay. Close Zozo Chat on your other devices and in other tabs first. One that is still open keeps saving to the cloud, and what it saved there is deleted too.",
				{ okText: "Delete cloud data", danger: true }
			);
			if (shouldDelete) await runWithButton(btnCloudDelete, "Deleting…", deleteCloudData);
		})()
);

// ── Quota display ──────────────────────────────────────────────────────────

function updateQuotaUI(usedBytes: number, quotaBytes: number) {
	if (!cloudQuotaFill || !cloudQuotaLabel) return;
	const pct = quotaBytes > 0 ? Math.min(100, (usedBytes / quotaBytes) * 100) : 0;
	cloudQuotaFill.style.width = `${pct}%`;
	cloudQuotaLabel.textContent = `${formatBytes(usedBytes)} / ${formatBytes(quotaBytes)}`;
}

// ── Status indicator ───────────────────────────────────────────────────────

function updateStatusIndicator(status: CloudStatus) {
	if (!cloudStatusIndicator) return;

	cloudStatusIndicator.className = "cloud-storage-status-dot";
	switch (status) {
		case "idle":
			cloudStatusIndicator.classList.add("cloud-storage-status-idle");
			break;
		case "busy":
			cloudStatusIndicator.classList.add("cloud-storage-status-busy");
			break;
		case "ready":
			cloudStatusIndicator.classList.add("cloud-storage-status-ready");
			break;
		case "error":
			cloudStatusIndicator.classList.add("cloud-storage-status-error");
			break;
		case "offline":
			cloudStatusIndicator.classList.add("cloud-storage-status-offline");
			break;
	}
}

// ── Event Listeners ────────────────────────────────────────────────────────

// Signed out: hide the section and leave the account's library
onAppEvent(
	"auth-state-changed",
	(event) =>
		void (async () => {
			if (event.detail.loggedIn) return;
			if (startupPresentation.migrationActive) await startupPresentation.ready;
			cloudStartupUserId = null;
			cloudStorageSection?.classList.add("hidden");
			const wasInCloud = cloudAccount.isCloudStorageOn();
			cloudStorage.leaveAccount();
			if (wasInCloud) await showLibrary();
		})()
);

// Session ready: show the section by tier and run the startup check.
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
			if (cloudStartupUserId === startupUserId) return;
			cloudStartupUserId = startupUserId;

			const tier = getSubscriptionTier(subscription);
			isPaid = tier === "pro" || tier === "pro_plus" || tier === "max";

			try {
				const shown = getStorage().kind;
				const prefs = await cloudAccount.fetchCloudPreferences();
				// Another tab or device moved the library since this page last looked.
				if (getStorage().kind !== shown) {
					await chatsService.reload();
					await personalityService.reloadFromDb();
				}
				cloudStorageSection?.classList.remove("hidden");
				updateSettingsUI();
				if (prefs?.isOn) {
					// The quota bar is not part of the startup decision, so let it load in the background.
					cloudAccount
						.fetchCloudQuota()
						.catch((error) => console.error("Cloud Storage quota fetch failed:", error));
				}

				// Onboarding owns its cloud-storage flow and remains the presentation blocker.
				const onboardingCompleted = localStorage.getItem("onboardingCompleted") === "true";
				if (!onboardingCompleted) {
					settleCloudStartup(startupUserId);
					return;
				}

				const result = cloudAccount.checkCloudOnLogin(subscription, prefs);
				if (result === "ready") settleCloudStartup(startupUserId);
			} catch (error) {
				console.error("Cloud Storage startup check failed:", error);
				settleCloudStartup(startupUserId);
			}
		})()
);

// Unlock required: show appropriate modal
onAppEvent(
	"cloud-unlock-required",
	(event) =>
		void (async () => {
			const { isFirstSetup, mode } = event.detail;
			const resolvedMode = mode ?? (isFirstSetup ? "setup" : "unlock");

			if (resolvedMode === "setup") {
				showCloudPrompt();
				return;
			}

			if (resolvedMode === "enable") {
				const shouldEnable = await confirmDialog(
					"Cloud Storage is turned off, but an encrypted copy of your chats and personas is still in the cloud. Do you want to turn it on again?",
					{
						okText: "Turn on",
						cancelText: "Not now"
					}
				);

				if (shouldEnable) {
					showEnableModal();
				} else {
					info({
						title: "Cloud Storage stays off",
						text: "You can turn it on anytime in Settings → Data Management."
					});
					settleCloudStartup();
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

// State changed: update indicator
onAppEvent("cloud-state-changed", (event) => {
	updateStatusIndicator(event.detail.status);
	updateSettingsUI();
});

// Quota updated: update progress bar
onAppEvent("cloud-quota-updated", (event) => {
	updateQuotaUI(event.detail.usedBytes, event.detail.quotaBytes);
});

// Settings from the cloud replaced the ones on this device. Settings.service.ts reads the rest itself.
onAppEvent("cloud-settings-applied", () => void reloadLoras());

// Shown on whichever button started the move, which stays disabled until it is done
onAppEvent("library-move-progress", (event) => {
	for (const button of [btnCloudConfirm, btnCloudMoveToDevice, btnCloudMoveLeft]) {
		if (button?.disabled) button.textContent = `Moving chat ${event.detail.current} of ${event.detail.total}…`;
	}
});

// The library moved, or the account's cloud data was deleted
onAppEvent(
	"library-moved",
	(event) =>
		void (async () => {
			updateSettingsUI();
			if (event.detail.enabled) void cloudAccount.fetchCloudQuota();
			await showLibrary();
			await countLeftOnDevice();
		})()
);

onAppEvent("subscription-updated", (event) => {
	const { tier } = event.detail;
	isPaid = tier === "pro" || tier === "pro_plus" || tier === "max";
	cloudStorageSection?.classList.remove("hidden");
	updateSettingsUI();
});
