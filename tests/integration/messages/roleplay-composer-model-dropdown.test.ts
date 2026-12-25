import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_STORAGE_KEYS } from "../../../src/constants/SettingsStorageKeys";
import { bootstrapAppDom } from "../../helpers/dom";

vi.mock("../../../src/services/Chats.service", () => ({
	getCurrentChat: vi.fn(async () => null)
}));

vi.mock("../../../src/services/Message.service", () => ({
	send: vi.fn()
}));

vi.mock("../../../src/services/Personality.service", () => ({
	onPersonasChange: vi.fn(),
	getSelected: vi.fn(async () => null)
}));

vi.mock("../../../src/services/Supabase.service", () => ({
	SUPABASE_URL: "https://example.supabase.co",
	getUserSubscription: vi.fn(async () => null),
	getSubscriptionTier: vi.fn(() => "free"),
	getAuthHeaders: vi.fn(async () => ({}))
}));

vi.mock("../../../src/services/CloudSettings.service", () => ({
	isCloudStorageOpen: vi.fn(() => false),
	queueSettingsPush: vi.fn()
}));

vi.mock("../../../src/services/Toast.service", () => ({
	warn: vi.fn(),
	danger: vi.fn()
}));

vi.mock("../../../src/services/Generate.service", () => ({ generate: vi.fn(), providerForModel: vi.fn() }));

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
