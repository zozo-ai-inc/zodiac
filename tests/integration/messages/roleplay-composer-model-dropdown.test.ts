import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_STORAGE_KEYS } from "../../../src/constants/SettingsStorageKeys";
import { bootstrapAppDom } from "../../helpers/dom";

vi.mock("@google/genai", () => ({
	GoogleGenAI: vi.fn(() => ({
		models: {
			generateContent: vi.fn()
		}
	}))
}));

vi.mock("../../../src/services/Chats.service", () => ({
	getCurrentChat: vi.fn(async () => null)
}));

vi.mock("../../../src/services/Message.service", () => ({
	send: vi.fn()
}));

vi.mock("../../../src/services/Personality.service", () => ({
	getSelected: vi.fn(async () => null)
}));

vi.mock("../../../src/services/Settings.service", () => ({
	getSettings: vi.fn(() => ({
		roleplaySuggestionModel: "",
		model: "openai/gpt-5.4",
		openRouterApiKey: "test-openrouter-key",
		geminiApiKey: "test-gemini-key",
		maxTokens: "512",
		temperature: "60",
		streamResponses: false,
		enableThinking: false,
		reasoningEffort: "high",
		safetySettings: []
	})),
	formatRoleplayDialogue: vi.fn((text: string) => text),
	formatRoleplayAction: vi.fn((text: string) => text)
}));

vi.mock("../../../src/services/Supabase.service", () => ({
	SUPABASE_URL: "https://example.supabase.co",
	getUserSubscription: vi.fn(async () => null),
	getSubscriptionTier: vi.fn(() => "free"),
	getAuthHeaders: vi.fn(async () => ({}))
}));

vi.mock("../../../src/services/Sync.service", () => ({
	isSyncActive: vi.fn(() => false),
	queueSettingsPush: vi.fn()
}));

vi.mock("../../../src/services/Toast.service", () => ({
	warn: vi.fn(),
	danger: vi.fn()
}));

vi.mock("../../../src/components/static/ApiKeyInput.component", () => ({
	shouldPreferPremiumEndpoint: vi.fn(() => false)
}));

vi.mock("../../../src/services/OpenRouter.service", () => ({
	buildOpenRouterRequest: vi.fn((request: Record<string, any>) => request),
	requestOpenRouterCompletion: vi.fn(async () => ({ text: JSON.stringify({ options: [] }) }))
}));

vi.mock("../../../src/utils/chatHistoryBuilder", () => ({
	UNRESTRICTED_SAFETY_SETTINGS: []
}));

function bootstrapRoleplayDom(): void {
	bootstrapAppDom();
}

describe("roleplay suggestion model dropdown", () => {
	beforeEach(() => {
		vi.resetModules();
		bootstrapRoleplayDom();
		window.localStorage.setItem(SETTINGS_STORAGE_KEYS.API_KEY, "test-gemini-key");
		window.localStorage.setItem(SETTINGS_STORAGE_KEYS.OPENROUTER_API_KEY, "test-openrouter-key");
	});

	afterEach(() => {
		document.body.innerHTML = "";
		window.localStorage.clear();
	});

	it("populates only the models offered for roleplay suggestions", async () => {
		const { applyChatCatalog, CHAT_MODELS, formatChatModelLabel } = await import("../../../src/types/Models");
		const { BUNDLED_MODEL_CATALOG } = await import("../../../src/backend-contract/bundled-model-catalog");
		const [suggested, other] = CHAT_MODELS.filter((model) => !model.deprecationDate && !model.premiumOnly);
		applyChatCatalog({
			...BUNDLED_MODEL_CATALOG.chat,
			models: [
				{ ...suggested, roleplaySuggestions: true },
				{ ...other, roleplaySuggestions: undefined }
			]
		});

		await import("../../../src/components/static/RoleplayComposer.component");

		const options = Array.from(document.querySelectorAll<HTMLOptionElement>("#roleplaySuggestionModel option"));
		expect(options.map((option) => option.textContent)).toEqual([formatChatModelLabel(suggested)]);
	});
});
