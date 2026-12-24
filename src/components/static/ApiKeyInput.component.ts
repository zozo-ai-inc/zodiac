import { getSubscriptionTier, type SubscriptionTier } from "../../services/Supabase.service";
import { getSettings, onSettingsChange, updateSettings } from "../../services/Settings.service";
import { onAppEvent } from "../../events";
import { validateGeminiApiKey, validateOpenRouterApiKey } from "../../services/ApiKeyValidation.service";

const geminiApiKeyInput = document.querySelector<HTMLInputElement>("#apiKeyInput");
const openRouterApiKeyInput = document.querySelector<HTMLInputElement>("#openRouterApiKeyInput");
const geminiError = document.querySelector<HTMLElement>("#gemini-api-key-error");
const openRouterError = document.querySelector<HTMLElement>("#openrouter-api-key-error");
const preferPremiumToggle = document.querySelector<HTMLDivElement>("#prefer-premium-endpoint-toggle");
const preferPremiumCheckbox = document.querySelector<HTMLInputElement>("#preferPremiumEndpoint");
const preferPremiumImageToggle = document.querySelector<HTMLDivElement>("#prefer-premium-image-endpoint-toggle");
const preferPremiumImageCheckbox = document.querySelector<HTMLInputElement>("#preferPremiumImageEndpoint");
const preferPremiumImageTitle = preferPremiumImageToggle?.querySelector<HTMLElement>(".settings-toggle-entry-title");
const preferPremiumImageSubtitle = preferPremiumImageToggle?.querySelector<HTMLElement>(
	".settings-toggle-entry-subtitle"
);

if (
	!geminiApiKeyInput ||
	!openRouterApiKeyInput ||
	!geminiError ||
	!openRouterError ||
	!preferPremiumToggle ||
	!preferPremiumCheckbox ||
	!preferPremiumImageToggle ||
	!preferPremiumImageCheckbox ||
	!preferPremiumImageTitle ||
	!preferPremiumImageSubtitle
) {
	console.error("One or more API key input elements are missing.");
	throw new Error("API key input initialization failed.");
}

const ensuredGeminiApiKeyInput = geminiApiKeyInput;
const ensuredOpenRouterApiKeyInput = openRouterApiKeyInput;
const ensuredGeminiError = geminiError;
const ensuredOpenRouterError = openRouterError;
const ensuredPreferPremiumToggle = preferPremiumToggle;
const ensuredPreferPremiumCheckbox = preferPremiumCheckbox;
const ensuredPreferPremiumImageToggle = preferPremiumImageToggle;
const ensuredPreferPremiumImageCheckbox = preferPremiumImageCheckbox;
const ensuredPreferPremiumImageTitle = preferPremiumImageTitle;
const ensuredPreferPremiumImageSubtitle = preferPremiumImageSubtitle;
const PREMIUM_SETTINGS_PUSH = { label: "premium endpoint settings" };

function renderApiKeys(): void {
	const { geminiApiKey, openRouterApiKey } = getSettings();
	ensuredGeminiApiKeyInput.value = geminiApiKey;
	ensuredOpenRouterApiKeyInput.value = openRouterApiKey;
}

function renderPremiumToggle(): void {
	const { hasPremiumAccess, preferPremiumEndpoint } = getSettings();
	ensuredPreferPremiumToggle.classList.toggle("hidden", !hasPremiumAccess);
	ensuredPreferPremiumCheckbox.checked = preferPremiumEndpoint;
}

/**
 * The hosted image toggle is only meaningful for accounts that can use the EDGE route.
 * Without hosted access there is a single usable BYOK path, so the toggle would be noise.
 */
function renderImagePremiumToggle(): void {
	const { hasHostedImageAccess, preferPremiumImageEndpoint } = getSettings();
	ensuredPreferPremiumImageToggle.classList.toggle("hidden", !hasHostedImageAccess);
	ensuredPreferPremiumImageCheckbox.checked = preferPremiumImageEndpoint;
}

function updateImagePremiumToggleCopy(tier: SubscriptionTier): void {
	const isMax = tier === "max";
	ensuredPreferPremiumImageTitle.textContent = isMax ? "Use Hosted Image Generation" : "Use Image Credits";
	ensuredPreferPremiumImageSubtitle.textContent = isMax
		? "Generate and edit images through Zozo Chat instead of your own API key."
		: "Generate and edit images with your credits instead of your own API key.";
}

function clearValidationState(input: HTMLInputElement, errorElement: HTMLElement): void {
	input.classList.remove("api-key-valid", "api-key-invalid");
	errorElement.classList.add("hidden");
}

function setValidationState(args: { input: HTMLInputElement; errorElement: HTMLElement; isValid: boolean }): void {
	args.input.classList.toggle("api-key-valid", args.isValid);
	args.input.classList.toggle("api-key-invalid", !args.isValid);
	args.errorElement.classList.toggle("hidden", args.isValid);
}

function attachValidation(args: {
	input: HTMLInputElement;
	errorElement: HTMLElement;
	validator: (apiKey: string) => Promise<boolean>;
}): void {
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;

	args.input.addEventListener("input", () => {
		const value = args.input.value.trim();
		if (debounceTimer) clearTimeout(debounceTimer);

		if (!value) {
			clearValidationState(args.input, args.errorElement);
			return;
		}

		debounceTimer = setTimeout(
			() =>
				void (async () => {
					const isValid = await args.validator(value);
					setValidationState({ input: args.input, errorElement: args.errorElement, isValid });
				})(),
			750
		);
	});
}

ensuredGeminiApiKeyInput.addEventListener("input", () =>
	updateSettings({ geminiApiKey: ensuredGeminiApiKeyInput.value })
);
ensuredOpenRouterApiKeyInput.addEventListener("input", () =>
	updateSettings({ openRouterApiKey: ensuredOpenRouterApiKeyInput.value })
);
ensuredPreferPremiumCheckbox.addEventListener("change", () =>
	updateSettings({ preferPremiumEndpoint: ensuredPreferPremiumCheckbox.checked }, PREMIUM_SETTINGS_PUSH)
);
ensuredPreferPremiumImageCheckbox.addEventListener("change", () =>
	updateSettings({ preferPremiumImageEndpoint: ensuredPreferPremiumImageCheckbox.checked }, PREMIUM_SETTINGS_PUSH)
);

onSettingsChange(["geminiApiKey", "openRouterApiKey"], renderApiKeys);
onSettingsChange(["hasPremiumAccess", "preferPremiumEndpoint"], renderPremiumToggle);
onSettingsChange(["hasHostedImageAccess", "preferPremiumImageEndpoint"], renderImagePremiumToggle);
onAppEvent("auth-state-changed", (event) =>
	updateImagePremiumToggleCopy(getSubscriptionTier(event.detail.subscription ?? null))
);
onAppEvent("subscription-updated", (event) => updateImagePremiumToggleCopy(event.detail.tier));

renderApiKeys();
renderPremiumToggle();
renderImagePremiumToggle();
updateImagePremiumToggleCopy("free");

attachValidation({
	input: ensuredGeminiApiKeyInput,
	errorElement: ensuredGeminiError,
	validator: validateGeminiApiKey
});

attachValidation({
	input: ensuredOpenRouterApiKeyInput,
	errorElement: ensuredOpenRouterError,
	validator: validateOpenRouterApiKey
});

export function shouldPreferPremiumEndpoint(): boolean {
	return getSettings().preferPremiumEndpoint;
}

export function hasGeminiApiKey(): boolean {
	return getSettings().geminiApiKey.trim().length > 0;
}

export function hasOpenRouterApiKey(): boolean {
	return getSettings().openRouterApiKey.trim().length > 0;
}

// Without hosted image access the preference counts as off, so image routing falls back to BYOK.
export function shouldPreferPremiumImageEndpoint(): boolean {
	const { hasHostedImageAccess, preferPremiumImageEndpoint } = getSettings();
	return hasHostedImageAccess && preferPremiumImageEndpoint;
}
