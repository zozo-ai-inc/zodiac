import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as cloudChats from "../../../src/services/CloudChats.service";
import * as localChats from "../../../src/services/LocalChats.service";
import { exportChat } from "../../../src/services/Chats.service";
import * as blobStore from "../../../src/services/BlobStore.service";
import * as cloudAccount from "../../../src/services/CloudAccount.service";
import * as pendingSaves from "../../../src/services/PendingSaves.service";
import * as toastService from "../../../src/services/Toast.service";
import type { DbChat } from "../../../src/types/Chat";
import type { ChatMessage } from "../../../src/types/ChatMessage";
import { messageFiles, messageImages, messageText, toFilePart } from "../../../src/utils/messageContent";
import { parseImportText, planTakeoutImport } from "../../../src/utils/takeout";
import { makeChat } from "../../fixtures/chats";
import { makeTextFile } from "../../fixtures/files";
import { makeModelMessage, makeUserMessage } from "../../fixtures/messages";
import { useCloneableFiles } from "../../helpers/cloneableFiles";

// Only the network edge is faked: reading a message's media stays real, so these tests follow the same
// blob-to-bytes path the app takes.
vi.mock("../../../src/services/CloudChats.service", async (importOriginal) => ({
	...(await importOriginal<typeof cloudChats>()),
	getChat: vi.fn(),
	loadCompleteMessages: vi.fn()
}));
vi.mock("../../../src/services/CloudAccount.service", async (importOriginal) => ({
	...(await importOriginal<typeof cloudAccount>()),
	isCloudStorageOn: vi.fn(),
	isCloudStorageOpen: vi.fn(),
	getCloudStatus: vi.fn()
}));
vi.mock("../../../src/services/PendingSaves.service", async (importOriginal) => ({
	...(await importOriginal<typeof pendingSaves>()),
	getCount: vi.fn()
}));
vi.mock("../../../src/services/BlobStore.service", async (importOriginal) => ({
	...(await importOriginal<typeof blobStore>()),
	downloadDecryptedBlob: vi.fn()
}));
vi.mock("../../../src/services/Toast.service", () => ({ info: vi.fn(), warn: vi.fn(), danger: vi.fn() }));
// These query the full app shell at import time and take no part in exporting.
vi.mock("../../../src/services/Settings.service", () => ({ isMobile: vi.fn(() => false) }));
vi.mock("../../../src/services/Message.service", () => ({ ensureRoundBlockUi: vi.fn() }));
vi.mock("../../../src/components/dynamic/message", () => ({ messageElement: vi.fn() }));

const blobRef = (blobId: string) => ({ __blob: true as const, blobId, mimeType: "image/png", size: 4, iv: "00" });

/** A cloud message, whose media is in encrypted storage. */
function makeCloudMessage(): ChatMessage {
	return makeModelMessage("", {
		content: [
			{ type: "text", text: "here" },
			{
				type: "file",
				name: "photo.png",
				mimeType: "image/png",
				size: 4,
				lastModified: 1,
				data: blobRef("attachment-blob")
			},
			{ type: "image", mimeType: "image/png", data: blobRef("image-blob") }
		]
	});
}

function turnOnCloudStorage(chatId: string): void {
	vi.mocked(cloudAccount.isCloudStorageOn).mockReturnValue(true);
	vi.mocked(cloudAccount.isCloudStorageOpen).mockReturnValue(true);
	vi.mocked(cloudAccount.getCloudStatus).mockReturnValue("ready");
	vi.mocked(pendingSaves.getCount).mockReturnValue(0);
	vi.mocked(cloudChats.getChat).mockResolvedValue(makeChat({ id: chatId, content: [] }));
	vi.mocked(cloudChats.loadCompleteMessages).mockImplementation(() => cloudChats.loadMedia([makeCloudMessage()]));
	vi.mocked(blobStore.downloadDecryptedBlob).mockResolvedValue({
		data: new Uint8Array([137, 80, 78, 71]),
		mimeType: "image/png"
	});
}

async function exportedText(chatId: string): Promise<string> {
	const createObjectURL = vi.mocked(URL.createObjectURL);
	await exportChat(chatId);
	expect(createObjectURL).toHaveBeenCalledOnce();
	return await (createObjectURL.mock.calls[0][0] as Blob).text();
}

async function restore(text: string): Promise<DbChat> {
	const parsed = await parseImportText(text, "chat_export.json");
	expect(parsed.kind).toBe("unified");
	const plan = planTakeoutImport({
		payload: parsed.payload,
		existingChats: [],
		existingPersonas: [],
		resolution: "copy"
	});
	return plan.chats[0];
}

describe("exportChat", () => {
	beforeAll(useCloneableFiles);
	afterAll(() => {
		vi.unstubAllGlobals();
	});

	beforeEach(() => {
		URL.createObjectURL = vi.fn(() => "blob:chat-export");
		URL.revokeObjectURL = vi.fn();
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("writes local attachment bytes into the file so a deleted chat can be restored from it", async () => {
		vi.mocked(cloudAccount.isCloudStorageOn).mockReturnValue(false);
		const attachment = makeTextFile("hello from the attachment", "note.txt");
		await localChats.putChats([
			makeChat({
				id: "local-chat",
				content: [
					makeUserMessage("", { content: [{ type: "text", text: "see attached" }, toFilePart(attachment)] })
				]
			})
		]);

		const restored = await restore(await exportedText("local-chat"));

		const [file] = messageFiles(restored.content[0]);
		expect(file.name).toBe("note.txt");
		expect(await (file.data as Blob).text()).toBe("hello from the attachment");
	});

	it("writes cloud media bytes into the file instead of blob references", async () => {
		turnOnCloudStorage("cloud-chat");

		const text = await exportedText("cloud-chat");

		expect(text).not.toContain("-blob");
		const [message] = (await restore(text)).content;
		expect((messageFiles(message)[0].data as Blob).size).toBe(4);
		expect(messageImages(message)[0].data).toBe("iVBORw==");
	});

	it("leaves the chat id out of the file so importing always creates a new chat", async () => {
		vi.mocked(cloudAccount.isCloudStorageOn).mockReturnValue(false);
		await localChats.putChats([makeChat({ id: "exported-chat" })]);

		const text = await exportedText("exported-chat");

		expect(text).not.toContain("exported-chat");
		const parsed = await parseImportText(text, "chat_export.json");
		const plan = planTakeoutImport({
			payload: parsed.payload,
			existingChats: [makeChat({ id: "exported-chat", content: [makeUserMessage("moved ahead")] })],
			existingPersonas: [],
			resolution: "overwrite",
			createId: () => "new-chat"
		});
		expect(plan.chats.map((chat) => chat.id)).toEqual(["new-chat"]);
		expect(plan.conflicts.chats).toBe(0);
	});

	it("exports the rest of a chat and names what is gone when a blob no longer exists", async () => {
		turnOnCloudStorage("lost-blob-chat");
		vi.mocked(blobStore.downloadDecryptedBlob).mockRejectedValue(new blobStore.BlobNotFoundError("image-blob"));

		const text = await exportedText("lost-blob-chat");

		const [message] = (await restore(text)).content;
		expect(messageText(message)).toBe("here");
		expect(message.content).toHaveLength(1);
		expect(toastService.warn).toHaveBeenCalledWith(expect.objectContaining({ title: "Chat exported" }));
		expect(toastService.warn).toHaveBeenCalledWith(
			expect.objectContaining({ text: expect.stringMatching(/2 attachments or images/) })
		);
	});

	it("refuses to export when media cannot be downloaded right now", async () => {
		turnOnCloudStorage("offline-blob-chat");
		vi.mocked(blobStore.downloadDecryptedBlob).mockRejectedValue(new Error("BlobStore: download failed"));

		await exportChat("offline-blob-chat");

		expect(URL.createObjectURL).not.toHaveBeenCalled();
		expect(toastService.danger).toHaveBeenCalledWith(expect.objectContaining({ title: "Export Failed" }));
	});

	it("refuses to export while local changes have not reached the cloud", async () => {
		turnOnCloudStorage("pending-chat");
		vi.mocked(pendingSaves.getCount).mockReturnValue(1);

		await exportChat("pending-chat");

		expect(URL.createObjectURL).not.toHaveBeenCalled();
		expect(toastService.danger).toHaveBeenCalledWith(expect.objectContaining({ title: "Export Failed" }));
	});

	it("refuses to export a cloud chat whose message history came back incomplete", async () => {
		turnOnCloudStorage("partial-chat");
		vi.mocked(cloudChats.loadCompleteMessages).mockRejectedValue(new Error("Not all messages could be read."));

		await exportChat("partial-chat");

		expect(URL.createObjectURL).not.toHaveBeenCalled();
		expect(toastService.danger).toHaveBeenCalledWith(expect.objectContaining({ title: "Export Failed" }));
	});
});
