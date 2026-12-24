import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeChat } from "../../fixtures/chats";
import { makePersona } from "../../fixtures/personas";
import { useCloneableFiles } from "../../helpers/cloneableFiles";
import { openFreshTestDb } from "../../helpers/db";
import { bootstrapAppDom } from "../../helpers/dom";
import { createFakeCloudBackend, FAKE_USER_ID, type FakeCloudBackend } from "../../helpers/fakeCloudBackend";
import type { ToastOptions } from "../../../src/types/Toast";
import { createTakeoutDocument } from "../../../src/utils/takeout";

// What personas and takeouts do while the library is in the cloud, with their real services, encryption and IndexedDB
// against an in-memory Supabase. The marketplace is a stub.
const backendRef = vi.hoisted(() => ({ current: null as FakeCloudBackend | null }));
const toasts = vi.hoisted(() => [] as Array<Omit<ToastOptions, "severity">>);
const MARKETPLACE_ID = vi.hoisted(() => "00000000-0000-4000-8000-0000000000aa");

vi.mock("../../../src/services/Supabase.service", () => ({
	get supabase() {
		return backendRef.current!.supabase;
	},
	getCurrentUser: async () => ({ id: FAKE_USER_ID }),
	getSubscriptionTier: () => "pro",
	getUserSubscription: async () => null,
	getMarketplacePersonaVersion: async () => ({ exists: true, version: 2 }),
	getMarketplacePersonaVersions: async () => new Map([[MARKETPLACE_ID, { exists: true, version: 2 }]]),
	fetchMarketplacePersona: async () => ({ name: "Ada 2", version: 2, prompt: "New prompt" })
}));
vi.mock("../../../src/services/Toast.service", () => {
	const add = (toast: Omit<ToastOptions, "severity">) => void toasts.push(toast);
	return { warn: add, info: add, danger: add };
});
vi.mock("../../../src/services/Overlay.service", () => ({ closeOverlay: () => undefined }));
vi.mock("../../../src/services/Chats.service", () => ({ initialize: async () => true, reload: async () => undefined }));
vi.mock("../../../src/services/Settings.service", () => ({ loadSettings: () => undefined }));
vi.mock("../../../src/services/Lora.service", () => ({ initialize: async () => undefined }));

const PASSWORD = "correct horse battery";

let backend: FakeCloudBackend;

async function openCloudDevice() {
	vi.resetModules();
	bootstrapAppDom();
	const { db } = await import("../../../src/services/Db.service");
	const cloudStorage = await import("../../../src/services/CloudStorage.service");
	const { moveToCloud } = await import("../../../src/services/LibraryMove.service");
	const personas = await import("../../../src/services/Personality.service");
	const takeout = await import("../../../src/services/Takeout.service");
	const cloudPersonas = await import("../../../src/services/CloudPersonas.service");
	cloudStorage.initialize();
	await db.personalities.put(
		makePersona({ id: MARKETPLACE_ID, name: "Ada", syncedFrom: MARKETPLACE_ID, version: 1, dateAdded: 7 })
	);
	expect(await moveToCloud(PASSWORD)).toEqual({ ok: true });
	await personas.initialize();
	return {
		db,
		personas,
		takeout,
		cloudPersonas: () => {
			cloudPersonas.clearCache();
			return cloudPersonas.listPersonas();
		}
	};
}

const failReadingPersonas = async () => {
	// Otherwise the ones that were just read are used, which are complete.
	(await import("../../../src/services/CloudPersonas.service")).clearCache();
	backend.state.failRequest = ({ table, operation }) =>
		table === "user_synced_personas" && operation === "select" ? { message: "network request failed" } : null;
};
const cardTitles = () =>
	[...document.querySelectorAll("#personalitiesDiv .personality-title")].map((title) => title.textContent);

beforeAll(useCloneableFiles);
afterAll(() => {
	vi.unstubAllGlobals();
});
beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	toasts.length = 0;
	localStorage.clear();
	backend = createFakeCloudBackend();
	backendRef.current = backend;
	await openFreshTestDb().then((db) => db.close());
});

describe("updating a marketplace persona that is in the cloud", () => {
	it("updates it there, keeps its date and leaves no unencrypted copy on the device", async () => {
		const { db, personas, cloudPersonas } = await openCloudDevice();

		expect(await personas.updateFromMarketplace(MARKETPLACE_ID, MARKETPLACE_ID)).toBe(true);

		expect(await db.personalities.toArray(), "nothing of a cloud library is stored unencrypted here").toEqual([]);
		expect(await cloudPersonas()).toMatchObject([{ id: MARKETPLACE_ID, name: "Ada 2", version: 2, dateAdded: 7 }]);
		expect((await personas.getAll()).map(({ name }) => name)).toEqual(["Ada 2"]);
	});

	it("can keep the old one as a copy", async () => {
		const { personas, cloudPersonas } = await openCloudDevice();

		expect(await personas.duplicateAndUpdate(MARKETPLACE_ID, MARKETPLACE_ID)).toBe(true);

		expect((await cloudPersonas()).map(({ name }) => name).sort()).toEqual(["Ada 2", "old - Ada"]);
	});
});

describe("takeouts of a library in the cloud", () => {
	const importFile = async (name: string) => {
		const document = await createTakeoutDocument({
			source: "local",
			categories: ["chats", "personas"],
			chats: [makeChat({ id: "00000000-0000-4000-8000-00000000000a", title: "Imported" })],
			personas: [makePersona({ id: MARKETPLACE_ID, name })],
			settings: {}
		});
		return new File([JSON.stringify(document)], "backup.json", { type: "application/json" });
	};

	it("imports without leaving unencrypted personas on the device", async () => {
		const { db, takeout, cloudPersonas } = await openCloudDevice();
		const inspection = await takeout.inspectTakeoutImport([await importFile("From the file")], "cloud");

		const result = await takeout.commitTakeoutImport(inspection, "overwrite");

		expect(result).toMatchObject({ imported: { chats: 1, personas: 1 }, partial: false });
		expect((await cloudPersonas()).map(({ name }) => name)).toEqual(["From the file"]);
		expect(await db.personalities.toArray(), "nothing of a cloud library is stored unencrypted here").toEqual([]);
	});

	it("fails instead of exporting a file without personas when they cannot be read", async () => {
		const { takeout } = await openCloudDevice();
		await failReadingPersonas();

		await expect(takeout.buildTakeoutExport(["personas"])).rejects.toThrow(/persona/i);
	});

	it("does not import over personas it could not read", async () => {
		const { takeout } = await openCloudDevice();
		await failReadingPersonas();

		await expect(takeout.inspectTakeoutImport([await importFile("From the file")], "cloud")).rejects.toThrow(
			/persona/i
		);
	});

	it("exports again once the connection is back", async () => {
		const { takeout } = await openCloudDevice();
		window.dispatchEvent(new Event("offline"));
		await expect(takeout.buildTakeoutExport(["personas"])).rejects.toThrow(/offline/i);

		window.dispatchEvent(new Event("online"));

		const { document } = await takeout.buildTakeoutExport(["personas"]);
		expect(document.payload.personas).toMatchObject([{ name: "Ada" }]);
	});
});

it("stays in the cloud when checking the account fails", async () => {
	const { db, personas, cloudPersonas } = await openCloudDevice();
	const { fetchCloudPreferences } = await import("../../../src/services/CloudAccount.service");
	backend.state.failRequest = ({ table }) =>
		table === "user_sync_preferences" ? { message: "network request failed" } : null;
	// The app checks again whenever the session is refreshed.
	await fetchCloudPreferences();
	backend.state.failRequest = () => null;

	expect(await personas.add(makePersona({ name: "Added afterwards" }))).toBe(true);

	expect(await db.personalities.toArray(), "it must not end up unencrypted on the device").toEqual([]);
	expect((await cloudPersonas()).map(({ name }) => name).sort()).toEqual(["Ada", "Added afterwards"]);
});

it("keeps the persona list on the page when it cannot be read again", async () => {
	const { personas } = await openCloudDevice();
	const before = cardTitles();
	expect(before).toContain("Ada");
	await failReadingPersonas();

	await personas.reloadFromDb();

	expect(cardTitles()).toEqual(before);
});
