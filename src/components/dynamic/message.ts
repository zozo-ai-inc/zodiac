import { isBlobReference } from "../../types/BlobReference";
import { ChatChangeError } from "../../types/Chat";
import type { ChatMessage, FilePart, ImagePart } from "../../types/ChatMessage";
import { type MessageDebugInfo } from "../../types/Message";
import type { Personality } from "../../types/Personality";
import hljs from "highlight.js";
import * as helpers from "../../utils/helpers";
import * as personalityService from "../../services/Personality.service";
import * as messageService from "../../services/Message.service";
import * as parserService from "../../services/Parser.service";
import * as chatsService from "../../services/Chats.service";
import { setupDropdownMenu } from "../../utils/dropdownMenu";
import { enhanceCodeBlocks, stripCodeBlockEnhancements } from "../../utils/codeBlocks";
import * as settingsService from "../../services/Settings.service";
import * as overlayService from "../../services/Overlay.service";
import { MENTION_RE, MENTION_RE_GLOBAL } from "../../utils/mentions";
import * as toastService from "../../services/Toast.service";
import { dispatchAppEvent } from "../../events";
import { loadFile, loadImageData, loadSignature } from "../../utils/blobResolver";
import { messageFiles, messageImages, messageReasoning, messageText } from "../../utils/messageContent";
import { isAiSkipTurnMarker, isSkipTurnMarker, NARRATOR_PERSONALITY_ID } from "../../utils/personalityMarkers";
import { formatOriginModelLabel } from "../../types/Models";

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

async function buildSkipNoticeElement(message: ChatMessage): Promise<HTMLElement | null> {
	if (!isSkipTurnMarker(message)) return null;

	const notice = document.createElement("div");
	notice.className = "skip-notice";

	let label = "You skipped your turn";
	if (isAiSkipTurnMarker(message)) {
		const persona = message.personalityid ? await personalityService.get(message.personalityid) : null;
		label = `${persona?.name || "Someone"} skipped their turn`;
	}

	notice.innerHTML = `<span class="material-symbols-outlined">skip_next</span> ${escapeHtml(label)}`;
	return notice;
}

function getRequestSlugs(debugInfo?: MessageDebugInfo): string[] {
	const slugs = [debugInfo?.requestSlug, ...(debugInfo?.requestSlugs ?? [])].filter(
		(value): value is string => !!value && value.trim().length > 0
	);

	return Array.from(new Set(slugs));
}

/** Request ids are noted on a message after it is shown, so they are looked up in the chat as it is now. */
function getMessageDebugInfoForDisplay(message: ChatMessage): MessageDebugInfo | undefined {
	const messages = chatsService.getLoadedMessages(chatsService.getCurrentChatId());
	const index = messages.findIndex((candidate) => candidate.id === message.id);
	const debugInfo = messages[index]?.debugInfo ?? message.debugInfo;
	if (index < 0 || !debugInfo || message.role !== "user" || !debugInfo.premiumEndpointEnabled) {
		return debugInfo;
	}

	let slugs = getRequestSlugs(debugInfo);
	if (slugs.length === 0) {
		// Not noted on the message itself, so use those of the replies up to the user's next message.
		const following = messages.slice(index + 1);
		const end = following.findIndex((next) => !next.hidden && next.role === "user");
		const replies = end < 0 ? following : following.slice(0, end);
		slugs = Array.from(new Set(replies.flatMap((reply) => getRequestSlugs(reply.debugInfo))));
	}
	return slugs.length > 0 ? { ...debugInfo, requestSlug: slugs[0], requestSlugs: slugs } : debugInfo;
}

async function decorateMentions(html: string): Promise<string> {
	if (!html.includes("@")) return html;

	const chat = await chatsService.getCurrentChat();
	if (!chat || chat.groupChat?.mode !== "dynamic") return html;

	const participantIds = Array.isArray(chat.groupChat.participantIds) ? chat.groupChat.participantIds : [];
	if (!participantIds.length) return html;

	const nameById = new Map<string, string>();
	for (const id of participantIds) {
		const persona = await personalityService.get(String(id));
		const resolved = persona || personalityService.getDefault();
		nameById.set(String(id), String(resolved?.name || "Unknown"));
	}

	const parser = new DOMParser();
	const wrapperDoc = parser.parseFromString(`<div>${html}</div>`, "text/html");
	const root = wrapperDoc.body.firstElementChild as HTMLElement | null;
	if (!root) return html;

	const walker = wrapperDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
	const toProcess: Text[] = [];
	while (walker.nextNode()) {
		const node = walker.currentNode as Text;
		toProcess.push(node);
	}

	for (const textNode of toProcess) {
		if (!textNode.nodeValue || !MENTION_RE.test(textNode.nodeValue)) continue;

		let parent: HTMLElement | null = textNode.parentElement;
		let insideCode = false;
		while (parent) {
			if (parent.tagName === "CODE" || parent.tagName === "PRE") {
				insideCode = true;
				break;
			}
			parent = parent.parentElement;
		}
		if (insideCode) continue;

		const fragment = wrapperDoc.createDocumentFragment();
		const text = textNode.nodeValue;
		let lastIndex = 0;
		for (const match of text.matchAll(MENTION_RE_GLOBAL)) {
			const full = match[0];
			const id = match[1];
			const name = nameById.get(id);
			if (!name) continue;

			const start = match.index ?? 0;
			if (start > lastIndex) {
				fragment.append(text.slice(lastIndex, start));
			}

			const span = wrapperDoc.createElement("span");
			span.className = "mention-chip";
			span.dataset.personaId = id;
			span.setAttribute("aria-label", `Mentioned ${escapeHtml(name)}`);
			span.textContent = name;
			fragment.append(span);

			lastIndex = start + full.length;
		}

		if (lastIndex < text.length) {
			fragment.append(text.slice(lastIndex));
		}

		textNode.replaceWith(fragment);
	}

	return root.innerHTML;
}

function unwrapMentionsToRaw(html: string): string {
	if (!html.includes("mention-chip")) return html;
	const parser = new DOMParser();
	const wrapperDoc = parser.parseFromString(`<div>${html}</div>`, "text/html");
	const root = wrapperDoc.body.firstElementChild as HTMLElement | null;
	if (!root) return html;

	const chips = root.querySelectorAll<HTMLElement>(".mention-chip[data-persona-id]");
	chips.forEach((chip) => {
		const id = chip.dataset.personaId;
		if (!id) return;
		chip.replaceWith(wrapperDoc.createTextNode(`@<${id}>`));
	});

	return root.innerHTML;
}

const IMAGE_PLACEHOLDER_ATTRIBUTE = "data-loading";

/** Inline images show at once; the others get their source from showStoredImages(). */
const imageSource = (image: ImagePart) =>
	typeof image.data === "string"
		? `src="data:${escapeHtml(image.mimeType)};base64,${image.data}"`
		: IMAGE_PLACEHOLDER_ATTRIBUTE;

async function buildThinkingContentHtml(message: ChatMessage): Promise<string> {
	const reasoning = messageReasoning(message);
	const thinkingText = reasoning.trim() ? await helpers.getDecoded(reasoning) : "";
	const imageHtml = messageImages(message, true)
		.map(
			(image) =>
				`<div class="thought-image-wrapper"><img class="thought-image" ${imageSource(image)} loading="lazy" /></div>`
		)
		.join("");

	return `${thinkingText}${imageHtml ? `<div class="thought-images">${imageHtml}</div>` : ""}`;
}

export const messageElement = async (message: ChatMessage): Promise<HTMLElement> => {
	const messageDiv = document.createElement("div");
	messageDiv.dataset.messageId = message.id;
	//add round index for visual grouping in RPG mode
	if (typeof message.roundIndex === "number") {
		messageDiv.dataset.roundIndex = String(message.roundIndex);
	}
	if (message.hidden) {
		const skipNotice = await buildSkipNoticeElement(message);
		if (skipNotice) {
			skipNotice.dataset.messageId = message.id;
			if (typeof message.roundIndex === "number") {
				skipNotice.dataset.roundIndex = String(message.roundIndex);
			}
			return skipNotice;
		}
		messageDiv.style.display = "none"; //hide system messages from normal view
		return messageDiv;
	}
	messageDiv.classList.add("message");
	const debugButtonMarkup = message.debugInfo
		? '<button class="btn-message-debug btn-textual material-symbols-outlined" title="Show request debug info" aria-label="Show request debug info">bug_report</button>'
		: "";

	//user message
	if (!message.personalityid) {
		const rawInitial = messageText(message);
		const initialHtmlRaw = (await helpers.getDecoded(rawInitial)) || "";
		const initialHtml = await decorateMentions(initialHtmlRaw);
		messageDiv.innerHTML = `<div class="message-header">
            <h3 class="message-role">You:</h3>
            <div class="message-actions">
                ${debugButtonMarkup}
                <button type="button" class="btn-edit btn-textual material-symbols-outlined" aria-label="Edit message">edit</button>
                <button type="button" class="btn-save btn-textual material-symbols-outlined" aria-label="Save edit" style="display: none;">save</button>
                <button type="button" class="btn-refresh btn-textual material-symbols-outlined" aria-label="Regenerate from here">refresh</button>
            </div>
        </div>
        <div class="message-role-api" style="display: none;">${message.role}</div>
        <div class="message-text">${initialHtml}</div>
        <div class="attachment-preview-container"></div>`;
		const previews = messageDiv.querySelector<HTMLElement>(".attachment-preview-container")!;
		previews.append(...messageFiles(message).map((file) => attachmentElement(file)));
	}
	//model message
	else {
		const isNarrator = message.personalityid === NARRATOR_PERSONALITY_ID;
		const personality: Personality = isNarrator
			? ({ name: "Narrator", image: "" } as Personality)
			: (await personalityService.get(String(message.personalityid))) || personalityService.getDefault();
		messageDiv.classList.add("message-model");
		if (isNarrator) {
			messageDiv.classList.add("message-narrator");
		}
		const rawInitial = messageText(message);
		const initialHtmlRaw = (await helpers.getDecoded(rawInitial)) || "";
		const initialHtml = await decorateMentions(initialHtmlRaw);
		// If we already have generated images, don't show loading spinner even if text is empty
		const visibleImages = messageImages(message);
		const hasImages = visibleImages.length > 0;
		const isLoading = rawInitial.trim().length === 0 && !hasImages;
		const thinkingContentHtml = await buildThinkingContentHtml(message);
		const hasThinking = thinkingContentHtml.trim().length > 0;

		if (isNarrator) {
			const originModelLabel = formatOriginModelLabel(message.originModel);
			const narratorFooterMarkup =
				originModelLabel || debugButtonMarkup
					? `<div class="narrator-footer">` +
						`${originModelLabel ? `<div class="message-originator narrator-originator" title="${escapeHtml(message.originModel || originModelLabel)}">Generated by ${escapeHtml(originModelLabel)}</div>` : ""}` +
						`${debugButtonMarkup ? `<div class="narrator-debug-actions">${debugButtonMarkup}</div>` : ""}` +
						`</div>`
					: "";
			// Simplified narrator header - no pfp, no persona switching
			messageDiv.innerHTML = `<div class="message-header narrator-header">
                <span class="narrator-icon material-symbols-outlined">auto_stories</span>
                <h3 class="message-role">Narrator</h3>
            </div>
            <div class="message-role-api" style="display: none;">${message.role}</div>
            ${
				hasThinking
					? `<div class="message-thinking">` +
						`<button class="thinking-toggle btn-textual" aria-expanded="false">Show reasoning</button>` +
						`<div class="thinking-content" hidden>${thinkingContentHtml}</div>` +
						`</div>`
					: ""
			}
                <div class="message-text${isLoading ? " is-loading" : ""}">
                    <span class="message-spinner"></span>
                    <div class="message-text-content">${initialHtml}</div>
            </div>
            ${narratorFooterMarkup}`;
			if (hasThinking) {
				const toggle = messageDiv.querySelector<HTMLButtonElement>(".thinking-toggle");
				const content = messageDiv.querySelector<HTMLElement>(".thinking-content");
				toggle?.addEventListener("click", () => {
					const expanded = toggle.getAttribute("aria-expanded") === "true";
					if (expanded) {
						toggle.setAttribute("aria-expanded", "false");
						toggle.textContent = "Show reasoning";
						content?.setAttribute("hidden", "");
					} else {
						toggle.setAttribute("aria-expanded", "true");
						toggle.textContent = "Hide reasoning";
						content?.removeAttribute("hidden");
					}
				});
			}
		} else {
			const originModelLabel = formatOriginModelLabel(message.originModel);
			messageDiv.innerHTML = `<div class="message-header">
                <img class="pfp" src="${personality.image}" loading="lazy"></img>
                <div class="message-title">
                    <h3 class="message-role">${personality.name}</h3>
                    ${originModelLabel ? `<div class="message-originator" title="${escapeHtml(message.originModel || originModelLabel)}">Generated by ${escapeHtml(originModelLabel)}</div>` : ""}
                </div>
                <div class="message-actions">
                    ${debugButtonMarkup}
                    <button type="button" class="btn-edit btn-textual material-symbols-outlined" aria-label="Edit message">edit</button>
                    <button type="button" class="btn-save btn-textual material-symbols-outlined" aria-label="Save edit" style="display: none;">save</button>
                    <button type="button" class="btn-clipboard btn-textual material-symbols-outlined" aria-label="Copy message">content_copy</button>
                    <button type="button" class="btn-refresh btn-textual material-symbols-outlined" aria-label="Regenerate from here">refresh</button>
                    <button type="button" class="btn-message-menu btn-textual material-symbols-outlined" aria-label="Message actions" aria-haspopup="menu" aria-expanded="false">more_vert</button>
                    <div class="dropdown-menu message-actions-menu" role="menu" aria-label="Message actions"></div>
                </div>
            </div>
            <div class="message-role-api" style="display: none;">${message.role}</div>
            ${
				hasThinking
					? `<div class="message-thinking">` +
						`<button class="thinking-toggle btn-textual" aria-expanded="false">Show reasoning</button>` +
						`<div class="thinking-content" hidden>${thinkingContentHtml}</div>` +
						`</div>`
					: ""
			}
                <div class="message-text${isLoading ? " is-loading" : ""}">
                    <span class="message-spinner"></span>
                    <div class="message-text-content">${initialHtml}</div>
            </div>
            <div class="message-images">
                ${
					hasImages
						? visibleImages
								.map((img, idx) => {
									const needsBlob = isBlobReference(img.data);
									return `
                    <div class="generated-image-wrapper${needsBlob ? " is-loading-blob" : ""}" data-index="${idx}">
                        <img class="generated-image" ${imageSource(img)} loading="lazy" />
                        ${needsBlob ? '<span class="message-spinner blob-spinner"></span>' : ""}
                        <div class="generated-image-overlay">
                            <button type="button" class="btn-textual btn-image-action btn-edit material-symbols-outlined" title="Edit this image" aria-label="Edit this image">edit</button>
                            <button type="button" class="btn-textual btn-image-action btn-attach material-symbols-outlined" title="Attach this image" aria-label="Attach this image">attachment</button>
                            <button type="button" class="btn-textual btn-image-action btn-download material-symbols-outlined" title="Download" aria-label="Download image">download</button>
                            <button type="button" class="btn-textual btn-image-action btn-expand material-symbols-outlined" title="Expand" aria-label="Expand image">open_in_full</button>
                        </div>
                    </div>`;
								})
								.join("")
						: ""
				}
            </div>
            <div class="message-grounding-rendered-content"></div>`;
			if (hasThinking) {
				const toggle = messageDiv.querySelector<HTMLButtonElement>(".thinking-toggle");
				const content = messageDiv.querySelector<HTMLElement>(".thinking-content");
				toggle?.addEventListener("click", () => {
					const expanded = toggle.getAttribute("aria-expanded") === "true";
					if (expanded) {
						toggle.setAttribute("aria-expanded", "false");
						toggle.textContent = "Show reasoning";
						content?.setAttribute("hidden", "");
					} else {
						toggle.setAttribute("aria-expanded", "true");
						toggle.textContent = "Hide reasoning";
						content?.removeAttribute("hidden");
					}
				});
			}
			if (message.grounding) {
				const shadow = messageDiv
					.querySelector<HTMLElement>(".message-grounding-rendered-content")!
					.attachShadow({ mode: "open" });
				shadow.innerHTML = message.grounding;
				// Search suggestion markup does not always include a carousel.
				const carousel = shadow.querySelector<HTMLDivElement>(".carousel");
				if (carousel) carousel.style.scrollbarWidth = "unset";
			}
		}
	}

	enhanceCodeBlocks(messageDiv);
	setupPersonaSwitching(messageDiv, message);

	setupMessageRegeneration(messageDiv, message.id);
	setupMessageDebug(messageDiv, message);
	setupMessageClipboard(messageDiv);
	setupMessageEditing(messageDiv, message);
	setupMessageMenu(messageDiv);
	setupGeneratedImageInteractions(messageDiv);

	// Not awaited, so the message shows while its media is downloaded.
	showStoredImages(messageDiv, message);

	// Signatures are cached by the time the user sends a message.
	for (const part of message.content) {
		if ("signature" in part && isBlobReference(part.signature)) void loadSignature(part.signature);
	}

	return messageDiv;
};

/** An attachment as shown in a message, with a button to remove it while the message is edited. */
function attachmentElement(file: FilePart, onRemove?: () => void): HTMLElement {
	const container = document.createElement("div");
	container.classList.add("attachment-container");

	if (file.mimeType.startsWith("image/")) {
		const image = document.createElement("img");
		image.alt = file.name;
		image.classList.add("attachment-image");
		if (isBlobReference(file.data)) {
			const settled = keepScrolledToBottom();
			void loadFile(file).then(async (loaded) => {
				if (loaded) {
					image.src = URL.createObjectURL(loaded);
					await waitForImageLoadOrError(image);
				} else {
					image.classList.add("attachment-image-error");
				}
				settled();
			});
		} else {
			image.src = URL.createObjectURL(file.data);
		}
		container.append(image);
	} else {
		const icon = document.createElement("span");
		icon.classList.add("material-symbols-outlined", "attachment-icon");
		icon.textContent = "text_snippet";

		const details = document.createElement("div");
		details.classList.add("attachment-details");
		const name = document.createElement("span");
		name.classList.add("attachment-name");
		name.textContent = file.name;
		const type = document.createElement("span");
		type.classList.add("attachment-type");
		type.textContent = file.mimeType;
		details.append(name, type);
		container.append(icon, details);
	}

	if (onRemove) {
		container.classList.add("editable-attachment");
		const removeButton = document.createElement("button");
		removeButton.classList.add("btn-textual", "material-symbols-outlined", "btn-remove-attachment");
		removeButton.textContent = "close";
		removeButton.addEventListener("click", onRemove);
		container.append(removeButton);
	}
	return container;
}

/**
 * The menu that stands in for a reply's buttons where the header is too narrow for them (`.message-header` in chat.css).
 * Its items press those buttons, which stay in place, so each action exists once and works the same from both.
 */
function setupMessageMenu(messageElement: HTMLElement) {
	const actions = messageElement.querySelector<HTMLElement>(".message-actions");
	const menuButton = actions?.querySelector<HTMLButtonElement>(".btn-message-menu");
	const menu = actions?.querySelector<HTMLElement>(".message-actions-menu");
	if (!actions || !menuButton || !menu) return;

	setupDropdownMenu(menuButton, menu, () => {
		// The edit button hides itself while the message is being edited.
		const buttons = Array.from(
			actions.querySelectorAll<HTMLButtonElement>(":scope > button:not(.btn-save, .btn-message-menu)")
		).filter((button) => button.style.display !== "none");
		menu.replaceChildren(
			...buttons.map((button) => {
				const icon = document.createElement("span");
				icon.className = "material-symbols-outlined";
				icon.setAttribute("aria-hidden", "true");
				icon.textContent = button.textContent;

				const item = document.createElement("button");
				item.type = "button";
				item.className = "dropdown-menu-item";
				item.setAttribute("role", "menuitem");
				item.disabled = button.disabled;
				item.append(icon, button.getAttribute("aria-label") ?? "");
				item.addEventListener("click", () => button.click());
				return item;
			})
		);
	});
}

function setupMessageDebug(messageElement: HTMLElement, message: ChatMessage) {
	const debugButtons = messageElement.querySelectorAll<HTMLButtonElement>(".btn-message-debug");
	if (debugButtons.length === 0) return;

	debugButtons.forEach((debugButton) => {
		debugButton.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
			overlayService.showMessageDebugModal(getMessageDebugInfoForDisplay(message));
		});
	});
}

function setupMessageEditing(messageElm: HTMLElement, message: ChatMessage) {
	const editButton = messageElm.querySelector<HTMLButtonElement>(".btn-edit");
	const saveButton = messageElm.querySelector<HTMLButtonElement>(".btn-save");
	const messageText =
		messageElm.querySelector<HTMLElement>(".message-text-content") ||
		messageElm.querySelector<HTMLElement>(".message-text");

	if (!editButton || !saveButton || !messageText) return;

	const attachments = messageElm.querySelector<HTMLElement>(".attachment-preview-container");
	let editedFiles: FilePart[] = [];

	const showEditedFiles = () => {
		attachments?.replaceChildren(
			...editedFiles.map((file) =>
				attachmentElement(file, () => {
					editedFiles = editedFiles.filter((other) => other !== file);
					showEditedFiles();
				})
			)
		);
	};

	editButton.addEventListener("click", () => {
		// Store original content to allow cancellation
		messageText.dataset.originalContent = unwrapMentionsToRaw(messageText.innerHTML);

		// Remove code block chrome before entering edit mode
		stripCodeBlockEnhancements(messageText);

		messageText.setAttribute("contenteditable", "true");
		messageText.innerText = parserService.parseHtmlToMarkdown(unwrapMentionsToRaw(messageText.innerHTML)) || ""; // Convert HTML to Markdown for editing
		messageText.focus();

		editedFiles = messageFiles(message);
		showEditedFiles();

		editButton.style.display = "none";
		saveButton.style.display = "inline-block";
	});

	saveButton.addEventListener(
		"click",
		() =>
			void (async () => {
				if (saveButton.disabled) return;
				saveButton.disabled = true;
				try {
					const text = unwrapMentionsToRaw(messageText.innerText);
					const updated = (await saveEditedMessage(message, text, editedFiles)) ?? message;
					messageElm.replaceWith(await messageElement(updated));
					hljs.highlightAll();
				} catch (error) {
					// The message stays in edit mode, so nothing the user wrote is lost.
					console.error("Failed to save an edited message", error);
					const isOutdated = error instanceof ChatChangeError;
					toastService.danger({
						title: "Save Failed",
						text: isOutdated
							? `${error.message} Your edit was not saved.`
							: "Failed to save your edited message. Please try again.",
						actions: isOutdated ? [{ label: "Show the newer version", onClick: reloadOpenChat }] : []
					});
				} finally {
					saveButton.disabled = false;
				}
			})()
	);

	messageText.addEventListener("keydown", (e) => {
		if (messageText.getAttribute("contenteditable") !== "true") return;
		// Save on Enter key (without shift for newlines)
		if (e.key === "Enter" && !e.shiftKey && !settingsService.isMobile()) {
			e.preventDefault();
			saveButton.click();
		}

		if (e.key === "Escape") {
			messageText.innerHTML = messageText.dataset.originalContent || "";
			enhanceCodeBlocks(messageElm);
			messageText.removeAttribute("contenteditable");
			// Back to the stylesheet, which hides it where the menu stands in for it.
			editButton.style.display = "";
			saveButton.style.display = "none";
			attachments?.replaceChildren(...messageFiles(message).map((file) => attachmentElement(file)));
		}
	});
}

function reloadOpenChat(dismiss: () => void): void {
	const chatId = chatsService.getCurrentChatId();
	if (chatId) void chatsService.loadChat(chatId);
	dismiss();
}

/** Returns the message as saved, or undefined when there was nothing to save. */
async function saveEditedMessage(
	message: ChatMessage,
	text: string,
	files: FilePart[]
): Promise<ChatMessage | undefined> {
	const chatId = chatsService.getCurrentChatId();
	if (!chatId || !text) return undefined;

	const change = (current: ChatMessage): ChatMessage => {
		const firstText = current.content.findIndex((part) => part.type === "text");
		const content = current.content.flatMap((part, index) => {
			if (part.type === "text") return index === firstText ? { ...part, text } : [];
			return part.type === "file" ? [] : part;
		});
		if (firstText < 0) content.push({ type: "text", text });
		return { ...current, content: [...content, ...files] };
	};
	await chatsService.changeChat(chatId, { edit: [{ id: message.id, change }] });
	return chatsService.getLoadedMessages(chatId).find((saved) => saved.id === message.id);
}

function setupMessageRegeneration(messageElement: HTMLElement, messageId: string) {
	const refreshButton = messageElement.querySelector<HTMLButtonElement>(".btn-refresh");
	if (!refreshButton) {
		console.error("Refresh button not found");
		return;
	}
	const { chats, currentChatId } = chatsService.getChatsState();
	if (chats.get(currentChatId ?? "")?.groupChat?.mode === "dynamic") {
		// Dynamic group chats cannot regenerate.
		refreshButton.remove();
		return;
	}

	refreshButton.addEventListener(
		"click",
		() =>
			void (async () => {
				const confirmation = await helpers.confirmDialogDanger(
					"This action will also clear messages after the response you wish to regenerate. This action cannot be undone!"
				);
				if (confirmation) {
					const originalText = refreshButton.textContent || "refresh";
					refreshButton.disabled = true;
					refreshButton.textContent = "hourglass_top";
					try {
						toastService.info({
							title: "Regenerating",
							text: "Deleting following messages and regenerating. This can take a while for long chats."
						});
						await messageService.regenerate(messageId);
					} catch (error) {
						console.error("Failed to regenerate message", error);
						toastService.danger({
							title: "Regeneration failed",
							text:
								error instanceof ChatChangeError
									? error.message
									: "An unexpected error occurred while regenerating the message."
						});
					} finally {
						refreshButton.disabled = false;
						refreshButton.textContent = originalText;
					}
				}
			})()
	);
}

function setupMessageClipboard(messageElement: HTMLElement) {
	const clipboardButton = messageElement.querySelector<HTMLButtonElement>(".btn-clipboard");
	// Confirms the copy too, because the copy button is out of sight when it is chosen from the menu.
	const menuButton = messageElement.querySelector<HTMLButtonElement>(".btn-message-menu");
	clipboardButton?.addEventListener(
		"click",
		() =>
			void (async () => {
				if (!clipboardButton) return;
				const messageContent =
					messageElement.querySelector<HTMLDivElement>(".message-text-content") ||
					messageElement.querySelector<HTMLDivElement>(".message-text");
				try {
					let markdown = parserService.parseHtmlToMarkdown(messageContent!) || "";
					//remove any line that ends with 'content\_copy' EXACTLY (it's not content_copy, it needs to match the slash).(artifact of code block bottom bar)
					const lines = markdown.split("\n");
					const cleanedLines: string[] = [];
					for (let i = 0; i < lines.length; i++) {
						if (!/content\\_copy$/.test(lines[i])) {
							cleanedLines.push(lines[i]);
						} else {
							// Remove the previous line if it exists
							if (cleanedLines.length > 0) {
								cleanedLines.pop();
							}
						}
					}
					markdown = cleanedLines.join("\n");
					await navigator.clipboard.writeText(markdown);
					clipboardButton.disabled = true;
					clipboardButton.innerHTML = "check";
					if (menuButton) menuButton.textContent = "check";
					setTimeout(() => {
						clipboardButton.innerHTML = "content_copy";
						if (menuButton) menuButton.textContent = "more_vert";
						clipboardButton.disabled = false;
					}, 1000);
				} catch (error) {
					console.error("Failed to copy message", error);
				}
			})()
	);
}

// Adds overlay button interactions (download + expand + edit + attach) & a lightweight lightbox
function setupGeneratedImageInteractions(root: HTMLElement) {
	const wrappers = root.querySelectorAll<HTMLElement>(".generated-image-wrapper");
	if (!wrappers.length) return;

	wrappers.forEach((wrap) => {
		const img = wrap.querySelector<HTMLImageElement>(".generated-image");
		const editBtn = wrap.querySelector<HTMLButtonElement>(".btn-edit");
		const attachBtn = wrap.querySelector<HTMLButtonElement>(".btn-attach");
		const downloadBtn = wrap.querySelector<HTMLButtonElement>(".btn-download");
		const expandBtn = wrap.querySelector<HTMLButtonElement>(".btn-expand");
		if (!img) return;

		// Helper to convert base64 image to File
		const imageToFile = async (): Promise<File> => {
			if (!img.src) {
				throw new Error("Image source unavailable");
			}

			// Preferred path: data URI
			if (img.src.startsWith("data:")) {
				const base64Data = img.src.split(",")[1] || "";
				const mimeType = img.src.match(/data:(.*?);/)?.[1] || "image/png";
				const byteString = atob(base64Data);
				const arrayBuffer = new ArrayBuffer(byteString.length);
				const uint8Array = new Uint8Array(arrayBuffer);
				for (let i = 0; i < byteString.length; i++) {
					uint8Array[i] = byteString.charCodeAt(i);
				}
				const blob = new Blob([uint8Array], { type: mimeType });
				const ext = mimeType.split("/")[1] || "png";
				return new File([blob], `image-${Date.now()}.${ext}`, { type: mimeType });
			}

			// Fallback path: blob/object URL
			if (img.src.startsWith("blob:")) {
				const response = await fetch(img.src);
				const blob = await response.blob();
				const mimeType = blob.type || "image/png";
				const ext = mimeType.split("/")[1] || "png";
				return new File([blob], `image-${Date.now()}.${ext}`, { type: mimeType });
			}

			throw new Error("Unsupported image source format");
		};

		// Edit button: attach image + toggle editing mode
		editBtn?.addEventListener(
			"click",
			(e) =>
				void (async () => {
					e.stopPropagation();
					try {
						const file = await imageToFile();

						// Dispatch custom event instead of manually modifying input
						dispatchAppEvent("attach-image-from-chat", { file, toggleEditing: true });
					} catch (err) {
						console.error("Failed to attach image for editing", err);
					}
				})()
		);

		// Attach button: just attach image without toggling editing
		attachBtn?.addEventListener(
			"click",
			(e) =>
				void (async () => {
					e.stopPropagation();
					try {
						const file = await imageToFile();

						// Dispatch custom event instead of manually modifying input
						dispatchAppEvent("attach-image-from-chat", { file, toggleEditing: false });
					} catch (err) {
						console.error("Failed to attach image", err);
					}
				})()
		);

		downloadBtn?.addEventListener("click", (e) => {
			e.stopPropagation();
			try {
				const a = document.createElement("a");
				a.href = img.src;
				// attempt to infer extension from mime
				const ext = (img.src.match(/data:(.*?);/)?.[1] || "image/png").split("/")[1];
				a.download = `zozo-chat-image-${Date.now()}.${ext}`;
				document.body.appendChild(a);
				a.click();
				a.remove();
			} catch (err) {
				console.error("Download failed", err);
			}
		});

		const openLightbox = () => {
			const existing = document.querySelector(".lightbox");
			if (existing) existing.remove();
			const overlay = document.createElement("div");
			overlay.className = "lightbox";
			overlay.innerHTML = `
                <div class="lightbox-backdrop"></div>
                <div class="lightbox-content" role="dialog" aria-modal="true">
                    <button class="lightbox-close material-symbols-outlined" aria-label="Close">close</button>
                    <img class="lightbox-image" src="${img.src}" />
                </div>`;
			document.body.appendChild(overlay);

			const escListener = (ev: KeyboardEvent) => {
				if (ev.key === "Escape") remove();
			};
			// Fade out before leaving the page, matching the fade in.
			const remove = () => {
				document.removeEventListener("keydown", escListener);
				if (overlay.classList.contains("lightbox--closing")) return;
				overlay.classList.add("lightbox--closing");
				window.setTimeout(() => overlay.remove(), 200);
			};
			overlay.querySelector(".lightbox-backdrop")?.addEventListener("click", remove);
			overlay.querySelector(".lightbox-close")?.addEventListener("click", remove);
			document.addEventListener("keydown", escListener);
		};

		expandBtn?.addEventListener("click", (e) => {
			e.stopPropagation();
			openLightbox();
		});
		// also click image to expand
		img.addEventListener("click", openLightbox);
	});
}

function setupPersonaSwitching(container: HTMLElement, message: ChatMessage): void {
	const personalityId = message.personalityid;
	if (!personalityId) {
		return;
	}

	const avatar = container.querySelector<HTMLElement>(".pfp");
	const name = container.querySelector<HTMLElement>(".message-role");
	const personaName = name?.textContent?.trim() || "Selected persona";

	const triggerElements = [avatar, name].filter((node): node is HTMLElement => Boolean(node));
	if (!triggerElements.length) {
		return;
	}

	const handleClick = (event: Event) => {
		event.stopPropagation();
		void attemptPersonaSwitch(String(personalityId), personaName);
	};

	triggerElements.forEach((element) => {
		element.classList.add("persona-switch-trigger");
		element.setAttribute("title", "Click to switch to this persona");
		element.addEventListener("click", handleClick);
	});
}

async function attemptPersonaSwitch(personalityId: string, personaName: string): Promise<void> {
	const isAvailable = await personalityService.isAvailable(personalityId).catch((error) => {
		console.error("Could not read the personas", error);
		return false;
	});
	if (!isAvailable) {
		toastService.warn({
			title: "Persona unavailable",
			text: "This persona is no longer available in your library."
		});
		return;
	}

	if (personalityService.getSelectedId() === personalityId) {
		toastService.info({
			title: "Persona already active",
			text: `${personaName} is already selected.`
		});
		return;
	}

	personalityService.select(personalityId);
	toastService.info({
		title: "Persona switched",
		text: `Now chatting as ${personaName}.`
	});
}

function isScrolledToBottom(): boolean {
	const container = document.querySelector<HTMLDivElement>("#scrollable-chat-container");
	if (!container) return false;
	const threshold = 50;
	return container.scrollHeight - container.scrollTop - container.clientHeight < threshold;
}

/** Call before media changes a message's height, and the returned function once it has. */
function keepScrolledToBottom(): () => void {
	const wasAtBottom = isScrolledToBottom();
	return () => {
		if (wasAtBottom) helpers.messageContainerScrollToBottom(true);
	};
}

function waitForImageLoadOrError(imgEl: HTMLImageElement): Promise<void> {
	if (imgEl.complete) {
		return Promise.resolve();
	}

	return new Promise((resolve) => {
		const done = () => resolve();
		imgEl.addEventListener("load", done, { once: true });
		imgEl.addEventListener("error", done, { once: true });
	});
}

/** Downloads the images that are kept in encrypted storage and shows each once it is there. */
function showStoredImages(messageDiv: HTMLElement, message: ChatMessage): void {
	const show = async (image: ImagePart, element: HTMLImageElement | undefined) => {
		if (!element || !isBlobReference(image.data)) return;
		const settled = keepScrolledToBottom();
		const data = await loadImageData(image);
		if (data) {
			element.src = `data:${image.mimeType};base64,${data}`;
			await waitForImageLoadOrError(element);
		}
		element.removeAttribute(IMAGE_PLACEHOLDER_ATTRIBUTE);

		const wrapper = element.closest(".generated-image-wrapper");
		const spinner = wrapper?.querySelector(".blob-spinner");
		wrapper?.classList.remove("is-loading-blob");
		if (data && element.naturalWidth > 0) {
			spinner?.remove();
		} else {
			wrapper?.classList.add("blob-load-error");
			if (spinner) {
				spinner.textContent = "Image unavailable";
				spinner.classList.remove("message-spinner");
				spinner.classList.add("blob-error-label");
			}
		}
		settled();
	};

	const generated = messageDiv.querySelectorAll<HTMLImageElement>(".generated-image");
	messageImages(message).forEach((image, index) => void show(image, generated[index]));
	const thoughts = messageDiv.querySelectorAll<HTMLImageElement>(".thought-image");
	messageImages(message, true).forEach((image, index) => void show(image, thoughts[index]));
}
