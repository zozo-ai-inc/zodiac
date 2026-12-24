import { createEvent, dispatchDocumentEvent, onAppEvent } from "../../events";
import { getSubscriptionTier } from "../../services/Supabase.service";
import {
	GEMINI_CHAT_MODELS,
	formatChatModelLabel,
	OPENROUTER_CHAT_MODELS,
	getAccessibleChatModels,
	getDefaultChatModel,
	getValidChatModel,
	isKnownChatModel,
	type ChatModelDefinition,
	type ChatModelAccess
} from "../../types/Models";
import { SETTINGS_STORAGE_KEYS } from "../../constants/SettingsStorageKeys";
import { holdModelPick, takeHeldModelPick } from "../../utils/heldModelPicks";

export const modelSelect = document.querySelector<HTMLSelectElement>("#selectedModel");
const geminiApiKeyInput = document.querySelector<HTMLInputElement>("#apiKeyInput");
const openRouterApiKeyInput = document.querySelector<HTMLInputElement>("#openRouterApiKeyInput");

if (!modelSelect || !geminiApiKeyInput || !openRouterApiKeyInput) {
	console.error("Model selector component initialization failed");
	throw new Error("Missing DOM element: #selectedModel, #apiKeyInput, or #openRouterApiKeyInput");
}

const ensuredModelSelect = modelSelect;
const ensuredGeminiApiKeyInput = geminiApiKeyInput;
const ensuredOpenRouterApiKeyInput = openRouterApiKeyInput;

let hasPremiumModelAccess = false;

function isPremiumEndpointPreferred(): boolean {
	const saved = localStorage.getItem(SETTINGS_STORAGE_KEYS.PREFER_PREMIUM_ENDPOINT);
	return hasPremiumModelAccess && (saved === null || saved === "true");
}

function buildAccess(): ChatModelAccess {
	const usePremiumEndpoint = isPremiumEndpointPreferred();
	return {
		hasGeminiAccess:
			hasPremiumModelAccess ||
			ensuredGeminiApiKeyInput.value.trim().length > 0 ||
			(localStorage.getItem(SETTINGS_STORAGE_KEYS.API_KEY) || "").trim().length > 0,
		hasOpenRouterAccess:
			hasPremiumModelAccess ||
			ensuredOpenRouterApiKeyInput.value.trim().length > 0 ||
			(localStorage.getItem(SETTINGS_STORAGE_KEYS.OPENROUTER_API_KEY) || "").trim().length > 0,
		isPremiumEndpointPreferred: usePremiumEndpoint
	};
}

function createModelOption(model: ChatModelDefinition, usePremiumLabel: boolean): HTMLOptionElement {
	const element = document.createElement("option");
	element.value = model.id;
	element.textContent = formatChatModelLabel(model, { usePremiumLabel });
	return element;
}

function setOptGroup(label: string, options: ChatModelDefinition[]): HTMLOptGroupElement {
	const optGroup = document.createElement("optgroup");
	optGroup.label = label;

	for (const option of options) {
		optGroup.append(createModelOption(option, false));
	}

	return optGroup;
}

export function refreshModelSelectorOptions(heldPick: string | null = null): void {
	const access = buildAccess();
	const savedPick = localStorage.getItem(SETTINGS_STORAGE_KEYS.MODEL) || "";
	const currentValue = heldPick || ensuredModelSelect.value || savedPick;
	const isSavedPickHeld =
		savedPick !== "" && !isKnownChatModel(savedPick) && holdModelPick(SETTINGS_STORAGE_KEYS.MODEL, savedPick);
	const available = getAccessibleChatModels(access);

	ensuredModelSelect.replaceChildren();

	if (access.isPremiumEndpointPreferred) {
		for (const model of available) {
			ensuredModelSelect.append(createModelOption(model, true));
		}
	} else {
		const geminiModels = available.filter((model) =>
			GEMINI_CHAT_MODELS.some((candidate) => candidate.id === model.id)
		);
		const openRouterModels = available.filter((model) =>
			OPENROUTER_CHAT_MODELS.some((candidate) => candidate.id === model.id)
		);

		if (geminiModels.length > 0) {
			ensuredModelSelect.append(setOptGroup("Gemini", geminiModels));
		}

		if (openRouterModels.length > 0) {
			ensuredModelSelect.append(setOptGroup("OpenRouter", openRouterModels));
		}
	}

	if (available.length === 0) {
		const option = document.createElement("option");
		option.value = "";
		option.textContent = "Add a Gemini or OpenRouter key to unlock models";
		option.disabled = true;
		option.selected = true;
		ensuredModelSelect.append(option);
		ensuredModelSelect.disabled = true;
		return;
	}

	ensuredModelSelect.disabled = false;
	ensuredModelSelect.value = getValidChatModel(currentValue, access) || getDefaultChatModel(access);

	if (isSavedPickHeld) {
		// Only shows the stand-in: "change" would save it over the pick.
		dispatchDocumentEvent("chat-model-changed", { model: ensuredModelSelect.value });
	} else if (ensuredModelSelect.value !== currentValue || heldPick) {
		ensuredModelSelect.dispatchEvent(new Event("change", { bubbles: true }));
	}
}

export const createChatModelChangedEvent = () =>
	createEvent(
		"chat-model-changed",
		{
			model: ensuredModelSelect.value
		},
		{ bubbles: true }
	);

ensuredModelSelect.addEventListener("change", () => {
	takeHeldModelPick(SETTINGS_STORAGE_KEYS.MODEL);
	dispatchDocumentEvent("chat-model-changed", { model: ensuredModelSelect.value });
});

ensuredGeminiApiKeyInput.addEventListener("input", () => refreshModelSelectorOptions());
ensuredOpenRouterApiKeyInput.addEventListener("input", () => refreshModelSelectorOptions());

onAppEvent("auth-state-changed", (event) => {
	const tier = getSubscriptionTier(event.detail.subscription ?? null);
	hasPremiumModelAccess = tier === "pro" || tier === "pro_plus" || tier === "max";
	refreshModelSelectorOptions();
});

onAppEvent("premium-endpoint-preference-changed", () => {
	refreshModelSelectorOptions();
});

onAppEvent("model-catalog-updated", () => {
	refreshModelSelectorOptions(takeHeldModelPick(SETTINGS_STORAGE_KEYS.MODEL));
	// What the selected model supports can have changed even when the selection has not.
	dispatchDocumentEvent("chat-model-changed", { model: ensuredModelSelect.value });
});

onAppEvent("settings-loaded-from-storage", () => {
	takeHeldModelPick(SETTINGS_STORAGE_KEYS.MODEL);
	refreshModelSelectorOptions();
	dispatchDocumentEvent("chat-model-changed", { model: ensuredModelSelect.value });
});

refreshModelSelectorOptions();
