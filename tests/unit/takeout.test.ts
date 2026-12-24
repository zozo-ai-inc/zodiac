import { describe, expect, it } from "vitest";

import { SETTINGS_STORAGE_KEYS } from "../../src/constants/SettingsStorageKeys";
import type { DbChat } from "../../src/types/Chat";
import type { ChatMessage } from "../../src/types/ChatMessage";
import type { DbPersonality } from "../../src/types/Personality";
import { TAKEOUT_SETTING_KEYS } from "../../src/constants/Takeout";
import { messageFiles, messageImages, messageText, toFilePart } from "../../src/utils/messageContent";
import {
	TAKEOUT_FORMAT,
	TAKEOUT_SCHEMA_VERSION,
	createTakeoutDocument,
	parseImportText,
	planTakeoutImport
} from "../../src/utils/takeout";
import { makeChat } from "../fixtures/chats";
import { makeModelMessage, makeUserMessage } from "../fixtures/messages";
import { makePersona } from "../fixtures/personas";
import { describeMessage } from "../helpers/messageFacts";
import { resign } from "../helpers/takeout";

const EXPORTED_AT = "2026-09-04T12:00:00.000Z";

const withMedia = (text: string, ...media: ChatMessage["content"]): Partial<ChatMessage> => ({
	content: [{ type: "text", text }, ...media]
});

function takeoutArgs(overrides: Record<string, unknown> = {}) {
	return {
		source: "local" as const,
		categories: ["chats", "media", "personas", "settings", "pins"] as const,
		chats: [] as DbChat[],
		personas: [] as DbPersonality[],
		settings: {} as Record<string, string>,
		exportedAt: EXPORTED_AT,
		...overrides
	};
}

describe("Zozo Chat takeout format", () => {
	it("creates a versioned, integrity-checked document while preserving logical IDs and attachment bytes", async () => {
		const attachment = new File(["hello takeout"], "notes.txt", {
			type: "text/plain",
			lastModified: 1_725_000_000_000
		});
		const persona = makePersona({ id: "persona-source" });
		const chat = makeChat({
			id: "chat-source",
			content: [
				makeUserMessage("hello", {
					personalityid: persona.id,
					...withMedia("hello", toFilePart(attachment))
				})
			]
		});

		const takeout = await createTakeoutDocument(
			takeoutArgs({
				chats: [chat],
				personas: [persona],
				settings: {
					[SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4",
					[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS]: JSON.stringify([chat.id])
				}
			})
		);

		expect(takeout.format).toBe(TAKEOUT_FORMAT);
		expect(takeout.schemaVersion).toBe(TAKEOUT_SCHEMA_VERSION);
		expect(takeout.appVersion).toMatch(/^\d+\.\d+\.\d+$/);
		expect(takeout.exportedAt).toBe(EXPORTED_AT);
		expect(takeout.payload.chats?.[0].id).toBe("chat-source");
		expect(takeout.payload.personas?.[0].id).toBe("persona-source");
		expect(takeout.manifest.counts).toMatchObject({
			chats: 1,
			messages: 1,
			personas: 1,
			attachments: 1
		});
		expect(takeout.integrity).toMatchObject({ algorithm: "SHA-256" });

		const portableAttachment = takeout.payload.chats?.[0].content[0].content[1];
		expect(portableAttachment).toMatchObject({
			type: "file",
			name: "notes.txt",
			mimeType: "text/plain",
			size: 13,
			lastModified: 1_725_000_000_000,
			data: "aGVsbG8gdGFrZW91dA=="
		});

		const parsed = await parseImportText(JSON.stringify(takeout), "zozo-chat-takeout.json");
		expect(parsed.kind).toBe("unified");
		expect(parsed.payload.chats?.[0].id).toBe("chat-source");

		const [restored] = parsed.payload.chats![0].content;
		expect(restored, "a message keeps its id and place").toMatchObject({
			id: chat.content[0].id,
			position: chat.content[0].position
		});
		expect(restored.content[1]).toMatchObject({
			name: "notes.txt",
			mimeType: "text/plain",
			size: 13,
			lastModified: 1_725_000_000_000,
			data: expect.objectContaining({ size: 13 })
		});
	});

	it("omits media cleanly when media is not selected", async () => {
		const chat = makeChat({
			content: [
				makeModelMessage(
					"",
					withMedia(
						"media",
						toFilePart(new File(["hello"], "hello.txt", { type: "text/plain" })),
						{ type: "image", mimeType: "image/png", data: "c2tldGNo", fromReasoning: true },
						{ type: "image", mimeType: "image/png", data: "aW1hZ2U=" }
					)
				)
			]
		});

		const takeout = await createTakeoutDocument(takeoutArgs({ categories: ["chats"], chats: [chat] }));
		const message = takeout.payload.chats![0].content[0];

		expect(message.content).toEqual([{ type: "text", text: "media" }]);
		expect(takeout.manifest.counts.attachments).toBe(0);
		expect(takeout.manifest.counts.generatedImages).toBe(0);
	});

	it("uses an allowlist for settings and requires the API-key category for readable credentials", async () => {
		const storedSettings = {
			[SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4",
			[SETTINGS_STORAGE_KEYS.THEME_SETTINGS]: JSON.stringify({
				colorTheme: "blue",
				mode: "dark",
				preference: "manual"
			}),
			[SETTINGS_STORAGE_KEYS.API_KEY]: "gemini-secret",
			[SETTINGS_STORAGE_KEYS.OPENROUTER_API_KEY]: "openrouter-secret",
			[SETTINGS_STORAGE_KEYS.CLOUD_MEDIA_MIGRATION_V1_DONE]: "true",
			"sb-project-auth-token": "must-never-export",
			"zodiac-sync-offline-queue": "must-never-export"
		};

		const withoutCredentials = await createTakeoutDocument(
			takeoutArgs({ categories: ["settings", "themes"], settings: storedSettings })
		);
		expect(withoutCredentials.payload.settings).toEqual({
			[SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4",
			[SETTINGS_STORAGE_KEYS.THEME_SETTINGS]: storedSettings[SETTINGS_STORAGE_KEYS.THEME_SETTINGS]
		});

		const withCredentials = await createTakeoutDocument(
			takeoutArgs({ categories: ["settings", "themes", "apiKeys"], settings: storedSettings })
		);
		expect(withCredentials.payload.settings).toMatchObject({
			[SETTINGS_STORAGE_KEYS.API_KEY]: "gemini-secret",
			[SETTINGS_STORAGE_KEYS.OPENROUTER_API_KEY]: "openrouter-secret"
		});
		expect(withCredentials.payload.settings).not.toHaveProperty(
			SETTINGS_STORAGE_KEYS.CLOUD_MEDIA_MIGRATION_V1_DONE
		);
		expect(withCredentials.payload.settings).not.toHaveProperty("sb-project-auth-token");
		expect(withCredentials.payload.settings).not.toHaveProperty("zodiac-sync-offline-queue");
	});

	it("counts LoRAs, pins, and roleplay records instead of their storage keys", async () => {
		const takeout = await createTakeoutDocument(
			takeoutArgs({
				categories: ["loras", "pins", "roleplay"],
				settings: {
					[SETTINGS_STORAGE_KEYS.LORAS]: JSON.stringify(["lora-1", "lora-2"]),
					[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS]: JSON.stringify(["chat-1", "chat-2"]),
					[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS]: JSON.stringify(["persona-1"]),
					[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_CATEGORIES]: JSON.stringify([
						{ id: "custom:scene", label: "Scene" }
					]),
					[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_ACTIONS]: JSON.stringify([
						{ id: "custom-action", label: "Action", text: "acts", category: "custom:scene" }
					]),
					[SETTINGS_STORAGE_KEYS.ROLEPLAY_FAVORITE_ACTIONS]: JSON.stringify(["custom-action"])
				}
			})
		);

		expect(takeout.manifest.counts).toMatchObject({ loras: 2, pins: 3, roleplay: 3 });
	});

	it("rejects a takeout whose payload no longer matches its integrity digest", async () => {
		const takeout = await createTakeoutDocument(takeoutArgs({ chats: [makeChat({ id: "chat-integrity" })] }));
		takeout.payload.chats![0].title = "tampered";

		await expect(parseImportText(JSON.stringify(takeout), "takeout.json")).rejects.toThrow(/integrity/i);
	});

	// Unknown keys are dropped rather than rejected: exports from older versions carry settings this
	// version no longer has, and rejecting them blocked whole restores.
	it("drops a setting this version does not know instead of importing it", async () => {
		const takeout = await createTakeoutDocument(
			takeoutArgs({ categories: ["settings"], settings: { [SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4" } })
		);
		takeout.payload.settings!["sb-project-auth-token"] = "must-never-import";
		await resign(takeout);

		const parsed = await parseImportText(JSON.stringify(takeout), "takeout.json");

		expect(parsed.payload.settings).toEqual({ [SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4" });
	});

	it("rejects a correctly signed document that contains a setting outside its declared categories", async () => {
		const takeout = await createTakeoutDocument(
			takeoutArgs({ categories: ["settings"], settings: { [SETTINGS_STORAGE_KEYS.MODEL]: "openai/gpt-5.4" } })
		);
		takeout.payload.settings![SETTINGS_STORAGE_KEYS.API_KEY] = "must-never-import";
		await resign(takeout);

		await expect(parseImportText(JSON.stringify(takeout), "takeout.json")).rejects.toThrow(
			/not allowed by its manifest categories/
		);
	});

	it("rejects a signed document whose payload contains a category omitted by its manifest", async () => {
		const takeout = await createTakeoutDocument(
			takeoutArgs({ categories: ["chats"], chats: [makeChat({ id: "undeclared-chat" })] })
		);
		takeout.manifest.categories = [];
		await resign(takeout);

		await expect(parseImportText(JSON.stringify(takeout), "takeout.json")).rejects.toThrow(/chats category/i);
	});

	it("rejects a signed attachment descriptor whose declared size does not match its bytes", async () => {
		const chat = makeChat({
			content: [
				makeUserMessage(
					"",
					withMedia("attachment", toFilePart(new File(["hello"], "hello.txt", { type: "text/plain" })))
				)
			]
		});
		const takeout = await createTakeoutDocument(takeoutArgs({ categories: ["chats", "media"], chats: [chat] }));
		Object.assign(takeout.payload.chats![0].content[0].content[1], { size: 999 });
		await resign(takeout);

		await expect(parseImportText(JSON.stringify(takeout), "takeout.json")).rejects.toThrow(/attachment size/i);
	});

	it.each([
		["single legacy chat", JSON.stringify({ title: "Legacy chat", timestamp: 123, content: [] }), "chats", 1],
		["legacy chat array", JSON.stringify([{ title: "One", timestamp: 1, content: [] }]), "chats", 1],
		[
			"single legacy persona",
			JSON.stringify({ name: "Legacy persona", prompt: "Hello", image: "" }),
			"personas",
			1
		],
		["legacy persona array", JSON.stringify([{ name: "One", prompt: "Hello", image: "" }]), "personas", 1]
	] as const)("detects a %s by validated shape", async (_label, text, category, count) => {
		const parsed = await parseImportText(text, "legacy.json");
		expect(parsed.kind).toBe("legacy");
		expect(parsed.categories).toEqual([category]);
		expect(parsed.payload[category]).toHaveLength(count);
	});
});

describe("takeout export of unreadable media", () => {
	const deadRef = { __blob: true as const, blobId: "dead", mimeType: "image/png", size: 4, iv: "00" };

	it("leaves dead media out of an otherwise complete takeout and names the chat it came from", async () => {
		const deadFile = {
			type: "file" as const,
			name: "gone.png",
			mimeType: "image/png",
			size: 4,
			lastModified: 1,
			data: deadRef
		};
		const damaged = makeChat({
			id: "damaged",
			title: "Damaged",
			content: [
				makeModelMessage(
					"",
					withMedia("kept text", deadFile, { type: "image", mimeType: "image/png", data: deadRef })
				)
			]
		});
		const healthy = makeChat({
			id: "healthy",
			title: "Healthy",
			content: [
				makeModelMessage("", withMedia("fine", { type: "image", mimeType: "image/png", data: "iVBORw==" }))
			]
		});

		const takeout = await createTakeoutDocument(
			takeoutArgs({ categories: ["chats", "media"], chats: [damaged, healthy] })
		);

		const parsed = await parseImportText(JSON.stringify(takeout), "takeout.json");
		const [damagedMessage, healthyMessage] = parsed.payload.chats!.map((chat) => chat.content[0]);
		expect(damagedMessage.content).toEqual([{ type: "text", text: "kept text" }]);
		expect(messageText(healthyMessage)).toBe("fine");
		expect(messageImages(healthyMessage)).toHaveLength(1);
		expect(takeout.manifest.missingMedia).toEqual([{ chat: "Damaged", count: 2 }]);
	});

	it("does not mention missing media when nothing is missing", async () => {
		const takeout = await createTakeoutDocument(
			takeoutArgs({ categories: ["chats", "media"], chats: [makeChat()] })
		);
		expect(takeout.manifest).not.toHaveProperty("missingMedia");
	});
});

describe("takeouts of released versions", () => {
	const FROZEN = import.meta.glob<string>("../fixtures/takeout/*.json", {
		query: "?raw",
		import: "default",
		eager: true
	});

	it.each(Object.keys(FROZEN))("keeps every message of %s when it is exported again", async (path) => {
		const old = JSON.parse(FROZEN[path]);
		const first = await parseImportText(FROZEN[path], "takeout.json");
		const chats = first.payload.chats!.map(({ lostMedia: _lostMedia, ...chat }) => chat as DbChat);

		const again = await createTakeoutDocument(takeoutArgs({ chats }));
		const second = await parseImportText(JSON.stringify(again), "takeout.json");

		for (const [index, chat] of second.payload.chats!.entries()) {
			const facts = await Promise.all(chat.content.map(describeMessage));
			expect(facts).toEqual(await Promise.all(first.payload.chats![index].content.map(describeMessage)));
			expect(chat.content.map(({ id, position }) => [id, position])).toEqual(
				chats[index].content.map(({ id, position }) => [id, position])
			);
			const oldTexts = old.payload.chats[index].content.map((message: any) =>
				message.parts.map((part: any) => (part.thought ? "" : (part.text ?? ""))).join("")
			);
			expect(facts.map((message) => message.text)).toEqual(oldTexts);
		}
		expect(again.manifest.counts).toMatchObject({
			chats: old.manifest.counts.chats,
			messages: old.manifest.counts.messages,
			attachments: old.manifest.counts.attachments
		});
	});

	it("gives repeated or missing message ids of an edited file new ones, so no message overwrites another", async () => {
		const [first, second] = [makeUserMessage("one"), makeUserMessage("two")];
		const takeout = await createTakeoutDocument(takeoutArgs({ chats: [makeChat({ content: [first, second] })] }));
		takeout.payload.chats![0].content[1].id = first.id;
		await resign(takeout);

		const { payload } = await parseImportText(JSON.stringify(takeout), "takeout.json");

		const { content } = payload.chats![0];
		expect(content.map(messageText)).toEqual(["one", "two"]);
		expect(new Set(content.map((message) => message.id)).size).toBe(2);
	});
});

describe("legacy chat export import", () => {
	const blobRef = (blobId: string) => ({ __blob: true, blobId, mimeType: "image/png", size: 4, iv: "00" });

	async function planLegacyChat(chat: unknown) {
		const parsed = await parseImportText(JSON.stringify(chat), "chat_export.json");
		return planTakeoutImport({
			payload: parsed.payload,
			existingChats: [],
			existingPersonas: [],
			resolution: "copy",
			createId: () => "imported-chat"
		});
	}

	it("imports a chat whose FileList attachments were exported as an index-keyed object", async () => {
		// The exact output of JSON.stringify on a two-file FileList in Chromium.
		const plan = await planLegacyChat({
			title: "Attachments",
			timestamp: 1,
			content: [{ role: "user", parts: [{ text: "see attached", attachments: { "0": {}, "1": {} } }] }]
		});

		expect(plan.chats[0].content[0].content).toEqual([{ type: "text", text: "see attached" }]);
		expect(plan.warnings).toEqual([expect.stringMatching(/“Attachments”.*2 attachments or images/)]);
	});

	it("drops cloud blob references so an import cannot dangle or share blobs with its original", async () => {
		const plan = await planLegacyChat({
			title: "Cloud chat",
			timestamp: 1,
			content: [
				{
					role: "user",
					parts: [{ text: "photo", attachments: [{ _blobRef: blobRef("attachment-blob") }] }]
				},
				{
					role: "model",
					parts: [{ text: "here", _thoughtSignatureRef: blobRef("signature-blob") }],
					generatedImages: [
						{ mimeType: "image/png", base64: "", _blobRef: blobRef("image-blob") },
						{ mimeType: "image/png", base64: "iVBORw==", _blobRef: blobRef("cached-image-blob") }
					]
				}
			]
		});

		const [userMessage, modelMessage] = plan.chats[0].content;
		expect(JSON.stringify(plan.chats[0])).not.toContain("-blob");
		expect(messageFiles(userMessage)).toEqual([]);
		expect(messageImages(modelMessage)).toEqual([{ type: "image", mimeType: "image/png", data: "iVBORw==" }]);
		expect(plan.warnings).toEqual([expect.stringMatching(/“Cloud chat”.*2 attachments or images/)]);
	});
});

describe("takeout import planning", () => {
	it("preserves logical IDs when the destination has no conflicts", () => {
		const persona = makePersona({ id: "persona-source" });
		const chat = makeChat({
			id: "chat-source",
			content: [makeUserMessage("Hello", { personalityid: persona.id })]
		});

		const plan = planTakeoutImport({
			payload: { chats: [chat], personas: [persona], settings: {} },
			existingChats: [],
			existingPersonas: [],
			resolution: "copy",
			createId: () => {
				throw new Error("No ID should be generated for a conflict-free restore");
			}
		});

		expect(plan.chats[0].id).toBe("chat-source");
		expect(plan.personas[0].id).toBe("persona-source");
		expect(plan.chats[0].content[0].personalityid).toBe("persona-source");
	});

	it("maps copied persona and chat IDs through every dependency in the imported package", () => {
		const importedPersona = makePersona({ id: "persona-conflict", name: "Imported persona" });
		const importedChat = makeChat({
			id: "chat-conflict",
			content: [makeUserMessage("Hello", { personalityid: importedPersona.id })],
			groupChat: {
				mode: "rpg",
				participantIds: [importedPersona.id],
				rpg: { turnOrder: [importedPersona.id, "user"] },
				dynamic: {
					allowPings: true,
					maxMessageGuardById: { [importedPersona.id]: 4 }
				}
			}
		});
		const generatedIds = ["persona-copy", "chat-copy"];

		const plan = planTakeoutImport({
			payload: {
				personas: [importedPersona],
				chats: [importedChat],
				settings: {
					[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS]: JSON.stringify([importedPersona.id]),
					[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS]: JSON.stringify([importedChat.id])
				}
			},
			existingPersonas: [makePersona({ id: importedPersona.id, name: "Existing persona" })],
			existingChats: [makeChat({ id: importedChat.id, title: "Existing chat" })],
			resolution: "copy",
			createId: () => generatedIds.shift()!
		});

		expect(plan.personaIdMap).toEqual({ "persona-conflict": "persona-copy" });
		expect(plan.chatIdMap).toEqual({ "chat-conflict": "chat-copy" });
		expect(plan.personas[0].id).toBe("persona-copy");
		expect(plan.chats[0].id).toBe("chat-copy");
		expect(plan.chats[0].content[0].personalityid).toBe("persona-copy");
		expect(plan.chats[0].content[0].id, "a copy is a different message").not.toBe(importedChat.content[0].id);
		expect(plan.chats[0].groupChat?.participantIds).toEqual(["persona-copy"]);
		expect(plan.chats[0].groupChat?.rpg?.turnOrder).toEqual(["persona-copy", "user"]);
		expect(plan.chats[0].groupChat?.dynamic?.maxMessageGuardById).toEqual({ "persona-copy": 4 });
		expect(JSON.parse(plan.settings[SETTINGS_STORAGE_KEYS.PINNED_PERSONA_IDS])).toEqual(["persona-copy"]);
		expect(JSON.parse(plan.settings[SETTINGS_STORAGE_KEYS.PINNED_CHAT_IDS])).toEqual(["chat-copy"]);
	});

	it("keeps IDs unchanged when the user chooses overwrite", () => {
		const importedPersona = makePersona({ id: "persona-conflict", name: "Imported persona" });
		const importedChat = makeChat({
			id: "chat-conflict",
			content: [makeUserMessage("Hello", { personalityid: importedPersona.id })]
		});

		const plan = planTakeoutImport({
			payload: { personas: [importedPersona], chats: [importedChat], settings: {} },
			existingPersonas: [makePersona({ id: importedPersona.id, name: "Existing persona" })],
			existingChats: [makeChat({ id: importedChat.id, title: "Existing chat" })],
			resolution: "overwrite",
			createId: () => {
				throw new Error("Overwrite must retain source IDs");
			}
		});

		expect(plan.personas[0].id).toBe("persona-conflict");
		expect(plan.chats[0].id).toBe("chat-conflict");
		expect(plan.chats[0].content[0].personalityid).toBe("persona-conflict");
		expect(plan.chats[0].content[0].id).toBe(importedChat.content[0].id);
	});

	it("remaps copied roleplay categories and actions through imported favorites", () => {
		const plan = planTakeoutImport({
			payload: {
				settings: {
					[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_CATEGORIES]: JSON.stringify([
						{ id: "custom:scene", label: "Imported scene" }
					]),
					[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_ACTIONS]: JSON.stringify([
						{
							id: "custom-action",
							label: "Imported action",
							text: "does the imported action",
							category: "custom:scene"
						}
					]),
					[SETTINGS_STORAGE_KEYS.ROLEPLAY_FAVORITE_ACTIONS]: JSON.stringify(["custom-action"])
				}
			},
			existingChats: [],
			existingPersonas: [],
			existingSettings: {
				[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_CATEGORIES]: JSON.stringify([
					{ id: "custom:scene", label: "Existing scene" }
				]),
				[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_ACTIONS]: JSON.stringify([
					{
						id: "custom-action",
						label: "Existing action",
						text: "does the existing action",
						category: "custom:scene"
					}
				]),
				[SETTINGS_STORAGE_KEYS.ROLEPLAY_FAVORITE_ACTIONS]: JSON.stringify(["custom-action"])
			},
			resolution: "copy",
			createId: (() => {
				const ids = ["scene-copy", "action-copy"];
				return () => ids.shift()!;
			})()
		});

		const categories = JSON.parse(plan.settings[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_CATEGORIES]);
		const actions = JSON.parse(plan.settings[SETTINGS_STORAGE_KEYS.ROLEPLAY_CUSTOM_ACTIONS]);
		const favorites = JSON.parse(plan.settings[SETTINGS_STORAGE_KEYS.ROLEPLAY_FAVORITE_ACTIONS]);
		expect(categories).toEqual([
			{ id: "custom:scene", label: "Existing scene" },
			{ id: "custom:scene-copy", label: "Imported scene" }
		]);
		expect(actions).toEqual([
			expect.objectContaining({ id: "custom-action", text: "does the existing action" }),
			expect.objectContaining({
				id: "custom-action-copy",
				text: "does the imported action",
				category: "custom:scene-copy"
			})
		]);
		expect(favorites).toEqual(["custom-action", "custom-action-copy"]);
		expect(plan.conflicts.roleplay).toBe(2);
	});

	it("skips records that already exist with equivalent content", () => {
		const persona = makePersona({ id: "persona-same" });
		const chat = makeChat({ id: "chat-same" });

		const plan = planTakeoutImport({
			payload: { personas: [persona], chats: [chat], settings: {} },
			existingPersonas: [structuredClone(persona)],
			existingChats: [structuredClone(chat)],
			resolution: "copy",
			createId: () => {
				throw new Error("Equivalent records must not be copied");
			}
		});

		expect(plan.personas).toEqual([]);
		expect(plan.chats).toEqual([]);
		expect(plan.skipped).toEqual({ chats: 1, personas: 1, roleplay: 0 });
		expect(plan.personaIdMap).toEqual({ "persona-same": "persona-same" });
		expect(plan.chatIdMap).toEqual({ "chat-same": "chat-same" });
	});

	it("rejects duplicate logical IDs inside the imported package before planning writes", () => {
		expect(() =>
			planTakeoutImport({
				payload: {
					chats: [
						makeChat({ id: "duplicate-chat", title: "First" }),
						makeChat({ id: "duplicate-chat", title: "Second" })
					]
				},
				existingChats: [],
				existingPersonas: [],
				resolution: "copy"
			})
		).toThrow(/duplicate chat id/i);
	});

	it("preserves and reports an unresolved persona reference instead of linking it to another persona", () => {
		const plan = planTakeoutImport({
			payload: {
				chats: [
					makeChat({
						id: "orphan-chat",
						content: [makeUserMessage("Hello", { personalityid: "missing-persona" })]
					})
				]
			},
			existingChats: [],
			existingPersonas: [],
			resolution: "copy"
		});

		expect(plan.chats[0].content[0].personalityid).toBe("missing-persona");
		expect(plan.warnings.join(" ")).toMatch(/missing-persona/);
	});
});

describe("Takeout setting keys", () => {
	// Tripwire for backwards compatibility. Exports made before a change still carry the old keys.
	// Before updating this list after removing or renaming a key, add a frozen export from the
	// current release to tests/fixtures/takeout/ and make sure it still restores. A renamed key also
	// needs a migration on import, or its value is silently dropped.
	it("lists exactly the settings older exports were written against", () => {
		expect(TAKEOUT_SETTING_KEYS).toEqual({
			settings: [
				"maxTokens",
				"TEMPERATURE",
				"model",
				"imageModel",
				"imageEditModel",
				"autoscroll",
				"streamResponses",
				"enableThinking",
				"reasoningEffort",
				"rpgGroupChatsProgressAutomatically",
				"allowPersonaPinging",
				"dynamicGroupChatPingOnly",
				"fullWidthChat",
				"uiScale",
				"preferPremiumEndpoint",
				"preferPremiumImageEndpoint"
			],
			themes: ["theme-settings"],
			loras: ["loras"],
			pins: ["pinnedChatIds", "pinnedPersonaIds", "pinnedModelIds"],
			roleplay: [
				"delimiterPreset",
				"customDialogueInstruction",
				"customActionInstruction",
				"customThoughtInstruction",
				"roleplaySuggestionModel",
				"roleplayFavoriteActions",
				"roleplayCustomCategories",
				"roleplayCustomActions"
			],
			apiKeys: ["API_KEY", "OPENROUTER_API_KEY"]
		});
	});
});
