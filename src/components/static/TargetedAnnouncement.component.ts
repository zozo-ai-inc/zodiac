import { DEBUG_ANNOUNCEMENT_STORAGE_KEY, type Announcement } from "../../types/Announcement";
import { onAppEvent } from "../../events";
import { getEligibleAnnouncements, recordAnnouncementReceipt } from "../../services/Announcement.service";
import * as overlayService from "../../services/Overlay.service";
import { getCurrentUser } from "../../services/Supabase.service";
import { startupPresentation } from "../../services/StartupPresentation.service";

const overlayElement = document.querySelector<HTMLElement>("#overlay");
const onboardingOverlayElement = document.querySelector<HTMLElement>("#onboarding-overlay");
const appDialogs = document.querySelectorAll<HTMLElement>("#main-container > .dialog");
const modalElement = document.querySelector<HTMLElement>("#targeted-announcement");
const closeButtonElement = document.querySelector<HTMLButtonElement>("#targeted-announcement-close");
const heroElement = document.querySelector<HTMLElement>("#targeted-announcement-hero");
const heroImageElement = document.querySelector<HTMLImageElement>("#targeted-announcement-image");
const titleElement = document.querySelector<HTMLElement>("#targeted-announcement-title");
const bodyElement = document.querySelector<HTMLElement>("#targeted-announcement-body");
const actionButtonElement = document.querySelector<HTMLButtonElement>("#targeted-announcement-action");

if (
	!overlayElement ||
	!onboardingOverlayElement ||
	!modalElement ||
	!closeButtonElement ||
	!heroElement ||
	!heroImageElement ||
	!titleElement ||
	!bodyElement ||
	!actionButtonElement
) {
	throw new Error("Missing targeted announcement DOM elements");
}

const overlay = overlayElement;
const onboardingOverlay = onboardingOverlayElement;
const modal = modalElement;
const closeButton = closeButtonElement;
const hero = heroElement;
const heroImage = heroImageElement;
const title = titleElement;
const body = bodyElement;
const actionButton = actionButtonElement;

let activeUserId: string | null = null;
let loadingUserId: string | null = null;
let loadedUserId: string | null = null;
let cloudStartupSettledUserId: string | null = null;
let currentAnnouncement: Announcement | null = null;
let appReady = false;
let presentationPaused = false;

function readDebugAnnouncement(): Announcement | null {
	if (!import.meta.env.DEV) return null;

	const stored = localStorage.getItem(DEBUG_ANNOUNCEMENT_STORAGE_KEY);
	if (!stored) return null;

	try {
		const value = JSON.parse(stored) as Partial<Announcement>;
		const action = value.action === "dismiss" || value.action === "next" ? value.action : null;
		if (
			typeof value.id !== "string" ||
			typeof value.key !== "string" ||
			typeof value.title !== "string" ||
			!value.title.trim() ||
			typeof value.body !== "string" ||
			!value.body.trim()
		) {
			throw new Error("Invalid debug announcement");
		}

		return {
			id: value.id,
			key: value.key,
			title: value.title,
			body: value.body,
			heroImageUrl: typeof value.heroImageUrl === "string" && value.heroImageUrl ? value.heroImageUrl : null,
			heroImageAlt: typeof value.heroImageAlt === "string" ? value.heroImageAlt : "",
			actionLabel:
				action && typeof value.actionLabel === "string" && value.actionLabel ? value.actionLabel : null,
			action
		};
	} catch {
		localStorage.removeItem(DEBUG_ANNOUNCEMENT_STORAGE_KEY);
		return null;
	}
}

let debugAnnouncement = readDebugAnnouncement();
let announcements: Announcement[] = debugAnnouncement ? [debugAnnouncement] : [];

function canPresent(): boolean {
	return (
		!startupPresentation.migrationActive &&
		!document.querySelector("#surface-plane .surface-plane__item:not(.hidden)") &&
		overlay.classList.contains("hidden") &&
		onboardingOverlay.classList.contains("hidden") &&
		Array.from(appDialogs).every((dialog) => dialog.classList.contains("hidden"))
	);
}

function showNextAnnouncement(): void {
	const modalAlreadyOpen = !modal.classList.contains("hidden");
	const announcement = announcements[0];
	const isDebugAnnouncement = announcement?.id === debugAnnouncement?.id;
	if (
		!appReady ||
		presentationPaused ||
		currentAnnouncement ||
		!announcement ||
		(!activeUserId && !isDebugAnnouncement) ||
		(activeUserId !== null && cloudStartupSettledUserId !== activeUserId) ||
		(!modalAlreadyOpen && !canPresent())
	) {
		return;
	}

	currentAnnouncement = announcement;
	title.textContent = announcement.title;
	body.textContent = announcement.body;

	hero.classList.add("hidden");
	heroImage.removeAttribute("src");
	heroImage.alt = announcement.heroImageAlt;
	if (announcement.heroImageUrl) {
		heroImage.onload = () => hero.classList.remove("hidden");
		heroImage.onerror = () => hero.classList.add("hidden");
		heroImage.src = announcement.heroImageUrl;
	}

	if (announcement.action && announcement.actionLabel) {
		actionButton.textContent = announcement.actionLabel;
		actionButton.classList.remove("hidden");
	} else {
		actionButton.classList.add("hidden");
	}

	if (!modalAlreadyOpen) {
		overlayService.show("targeted-announcement");
		requestAnimationFrame(() => closeButton.focus());
	}
	if (!isDebugAnnouncement && activeUserId) {
		void recordAnnouncementReceipt(activeUserId, announcement.id, "seen");
	}
}

function removeCurrentAnnouncement(): Announcement | null {
	const announcement = currentAnnouncement;
	if (!announcement) return null;

	announcements = announcements.filter((candidate) => candidate.id !== announcement.id);
	if (announcement.id === debugAnnouncement?.id) debugAnnouncement = null;
	currentAnnouncement = null;
	return announcement;
}

function dismissCurrentAnnouncement(actioned: boolean): void {
	const isDebugAnnouncement = currentAnnouncement?.id === debugAnnouncement?.id;
	const announcement = removeCurrentAnnouncement();
	if (!announcement) return;

	presentationPaused = true;
	if (isDebugAnnouncement) {
		localStorage.removeItem(DEBUG_ANNOUNCEMENT_STORAGE_KEY);
	} else if (activeUserId) {
		void recordAnnouncementReceipt(activeUserId, announcement.id, actioned ? "actioned" : "dismissed");
	}
	overlayService.closeOverlay();
}

async function loadAnnouncements(userId: string): Promise<void> {
	if (loadingUserId === userId || loadedUserId === userId) return;

	activeUserId = userId;
	loadingUserId = userId;
	presentationPaused = false;
	const eligibleAnnouncements = await getEligibleAnnouncements();
	if (activeUserId !== userId) return;

	announcements = debugAnnouncement
		? [
				debugAnnouncement,
				...eligibleAnnouncements.filter((announcement) => announcement.id !== debugAnnouncement?.id)
			]
		: eligibleAnnouncements;
	loadedUserId = userId;
	loadingUserId = null;
	showNextAnnouncement();
}

closeButton.addEventListener("click", () => dismissCurrentAnnouncement(false));

actionButton.addEventListener("click", () => {
	const announcement = currentAnnouncement;
	if (!announcement) return;

	const action = announcement.action;
	const isDebugAnnouncement = announcement.id === debugAnnouncement?.id;
	const dismissedAnnouncement = removeCurrentAnnouncement();
	if (!dismissedAnnouncement) return;

	if (isDebugAnnouncement) {
		localStorage.removeItem(DEBUG_ANNOUNCEMENT_STORAGE_KEY);
	} else if (activeUserId) {
		void recordAnnouncementReceipt(activeUserId, dismissedAnnouncement.id, "actioned");
	}
	if (action === "next" && announcements.length) {
		showNextAnnouncement();
		return;
	}

	presentationPaused = true;
	overlayService.closeOverlay();
});

document.addEventListener("keydown", (event) => {
	if (event.key === "Escape" && !modal.classList.contains("hidden")) {
		event.preventDefault();
		dismissCurrentAnnouncement(false);
	}
});

const overlayObserver = new MutationObserver(() => showNextAnnouncement());
overlayObserver.observe(overlay, { attributes: true, attributeFilter: ["class"] });
overlayObserver.observe(onboardingOverlay, { attributes: true, attributeFilter: ["class"] });
appDialogs.forEach((dialog) => overlayObserver.observe(dialog, { attributes: true, attributeFilter: ["class"] }));

// Capture the non-bubbling surface event, then allow any handoff to another dialog to finish.
document.addEventListener("surface-closed", () => requestAnimationFrame(showNextAnnouncement), true);

onAppEvent("cloud-startup-settled", (event) => {
	cloudStartupSettledUserId = event.detail.userId;
	showNextAnnouncement();
});

onAppEvent("auth-state-changed", (event) => {
	if (event.detail.loggedIn && event.detail.session) {
		const userId = event.detail.session.user.id;
		if (cloudStartupSettledUserId !== userId) cloudStartupSettledUserId = null;
		activeUserId = userId;
		void loadAnnouncements(userId);
		return;
	}

	activeUserId = null;
	loadingUserId = null;
	loadedUserId = null;
	cloudStartupSettledUserId = null;
	currentAnnouncement = null;
	announcements = debugAnnouncement ? [debugAnnouncement] : [];
	presentationPaused = !debugAnnouncement;
	showNextAnnouncement();
});

async function initializeAnnouncements(): Promise<void> {
	if (startupPresentation.migrationActive) await startupPresentation.ready;
	const user = await getCurrentUser();
	appReady = true;
	if (user) {
		activeUserId = user.id;
		void loadAnnouncements(user.id);
	}
	showNextAnnouncement();
}

if (document.readyState === "complete") {
	void initializeAnnouncements();
} else {
	window.addEventListener("load", () => void initializeAnnouncements(), { once: true });
}
