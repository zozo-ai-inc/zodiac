/**
 * Turns stored messages into what a model is sent, and holds the small DOM helpers replies are rendered with.
 */

import type { RequestMessage, RequestPart } from "../types/Generate";
import type { Message } from "../types/Message";
import { isOpenRouterModel } from "../types/Models";
import { resolveAttachmentFile, resolveGeneratedImageSrc, resolveThoughtSignature } from "./blobResolver";
import { maybePrefixSpeaker } from "./chatHistory";
import * as helpers from "./helpers";

// ================================================================================
// REQUEST HISTORY
// ================================================================================

/**
 * What a model is sent of one stored message, or null when nothing of it is. Reasoning is left out: no provider wants
 * it back. In group chats, `speaker` says who wrote the message.
 */
export async function toRequestMessage(message: Message, speaker?: string): Promise<RequestMessage | null> {
	// Signatures of models reached through OpenRouter are in a format Google rejects.
	const isSignedByGoogle = message.role === "model" && !isOpenRouterModel(message.originModel || "");
	const content: RequestPart[] = [];

	for (const part of message.parts) {
		if (part.thought) continue;
		const text = part.text || "";
		if (text.trim()) {
			const isFirstText = !content.some((other) => other.type === "text");
			const signature = isSignedByGoogle ? await resolveThoughtSignature(part) : undefined;
			content.push({
				type: "text",
				text: speaker && isFirstText ? maybePrefixSpeaker(text, speaker) : text,
				...(signature ? { signature } : {})
			});
		}
		for (const attachment of Array.from(part.attachments ?? [])) {
			const file = await resolveAttachmentFile(attachment);
			const data = await helpers.fileToBase64(file);
			if (!data) continue;
			const mimeType = file.type || "application/octet-stream";
			content.push(
				mimeType.startsWith("image/")
					? { type: "image", mimeType, data }
					: { type: "file", mimeType, data, name: file.name }
			);
		}
	}

	for (const image of message.generatedImages ?? []) {
		if (image.thought) continue;
		const src = await resolveGeneratedImageSrc(image);
		const data = src.slice(src.indexOf(",") + 1);
		if (!data) continue;
		const signature = isSignedByGoogle ? await resolveThoughtSignature(image) : undefined;
		content.push({ type: "image", mimeType: image.mimeType, data, ...(signature ? { signature } : {}) });
	}

	if (content.length === 0) return null;
	return { role: message.role === "user" ? "user" : "assistant", content: withSignaturesSentOnce(content) };
}

/** Messages saved up to v1.8.19 can carry a copy of the reply's signature on an earlier part than the one it covers. */
function withSignaturesSentOnce(content: RequestPart[]): RequestPart[] {
	return content.map((part, index) => {
		if (part.type !== "text" || !part.signature) return part;
		const isRepeated = content
			.slice(index + 1)
			.some((later) => later.type === "text" && later.signature === part.signature);
		return isRepeated ? { type: "text", text: part.text } : part;
	});
}

// ================================================================================
// GROUNDING RENDERING
// ================================================================================

/**
 * Renders grounding content to an element's shadow DOM.
 * This is used to display Google Search grounding results.
 */
export function renderGroundingToShadowDom(element: Element, content: string): void {
	if (!content) return;

	const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
	shadow.innerHTML = content;

	// Fix carousel scrollbar styling if present
	const carousel = shadow.querySelector<HTMLDivElement>(".carousel");
	if (carousel) {
		carousel.style.scrollbarWidth = "unset";
	}
}

// ================================================================================
// THINKING UI
// ================================================================================

/**
 * Creates the thinking UI elements (toggle button + content container).
 * Returns an object with references to the created elements.
 */
export interface ThinkingUiElements {
	wrapper: HTMLDivElement;
	toggle: HTMLButtonElement;
	content: HTMLDivElement;
}

export function createThinkingUiElements(): ThinkingUiElements {
	const wrapper = document.createElement("div");
	wrapper.className = "message-thinking";

	const toggle = document.createElement("button");
	toggle.className = "thinking-toggle btn-textual";
	toggle.setAttribute("aria-expanded", "false");
	toggle.textContent = "Show reasoning";

	const content = document.createElement("div");
	content.className = "thinking-content";
	content.setAttribute("hidden", "");

	wrapper.append(toggle, content);

	// Setup toggle behavior
	toggle.addEventListener("click", () => {
		const expanded = toggle.getAttribute("aria-expanded") === "true";
		if (expanded) {
			toggle.setAttribute("aria-expanded", "false");
			toggle.textContent = "Show reasoning";
			content.setAttribute("hidden", "");
		} else {
			toggle.setAttribute("aria-expanded", "true");
			toggle.textContent = "Hide reasoning";
			content.removeAttribute("hidden");
		}
	});

	return { wrapper, toggle, content };
}

/**
 * Ensures thinking UI exists on a message element, creating it if needed.
 * Returns the thinking content element, or null if the message structure is invalid.
 */
export function ensureThinkingUi(messageElement: HTMLElement): HTMLDivElement | null {
	// Check if already exists
	const existing = messageElement.querySelector<HTMLDivElement>(".thinking-content");
	if (existing) {
		return existing;
	}

	// Find insertion point
	const messageTextWrapper = messageElement.querySelector<HTMLDivElement>(".message-text");
	if (!messageTextWrapper) {
		return null;
	}

	// Create and insert
	const { wrapper, content } = createThinkingUiElements();
	messageTextWrapper.insertAdjacentElement("beforebegin", wrapper);

	return content;
}

// ================================================================================
// ERROR MESSAGES
// ================================================================================

/**
 * Error message types for different failure scenarios.
 */
export type ErrorMessageType = "generation" | "image_generation" | "image_editing";

const ERROR_MESSAGES: Record<ErrorMessageType, string> = {
	generation: "Error: Unable to get a response from the AI. Please try again by regenerating the response.",
	image_generation:
		"I'm sorry, I couldn't generate the image you requested. Try regenerating the response, or picking a different image model in the settings.",
	image_editing: "I'm sorry, I couldn't edit the image. Please try again or check that the image is valid."
};

/**
 * Creates an error message for the given error type.
 */
export function createErrorMessage(type: ErrorMessageType, personalityId: string): Message {
	return {
		role: "model",
		parts: [{ text: ERROR_MESSAGES[type] }],
		personalityid: personalityId
	};
}
