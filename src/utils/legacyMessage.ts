/**
 * Reads messages written before ChatMessage existed, in every form they were stored in: IndexedDB up to v1.8.19, synced
 * rows, v1 takeouts, and the plain JSON exports before those. It never throws and never drops a message, because its
 * result replaces the original. tests/fixtures/ holds what each released version really wrote.
 */
import { isBlobReference, type BlobReference } from "../types/BlobReference";
import type { ChatMessage, FilePart, ImagePart, MessagePart, ReasoningPart } from "../types/ChatMessage";
import { legacyMessageId } from "./messageIds";

type Fields = Record<string, unknown>;

const KNOWN_FIELDS = new Set([
	"role",
	"parts",
	"personalityid",
	"groundingContent",
	"generatedImages",
	"thinking",
	"hidden",
	"interrupted",
	"roundIndex",
	"originModel",
	"debugInfo"
]);

export interface ConvertOptions {
	/**
	 * Runs for each attachment or image whose bytes the source does not contain, which is then left out. Without it, a
	 * lost image stays as an empty one, so a chat still shows that there was an image.
	 */
	onLostMedia?: () => void;
}

const isFields = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Blob);
const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** The messages of a chat stored as an array inside the chat, with the ids every device gives them. */
export function convertLegacyChatContent(chatId: string, content: unknown[], options?: ConvertOptions): ChatMessage[] {
	return content.map((message, index) =>
		convertLegacyMessage(message, legacyMessageId(chatId, index), index, options)
	);
}

export function convertLegacyMessage(
	source: unknown,
	id: string,
	position: number,
	options: ConvertOptions = {}
): ChatMessage {
	if (!isFields(source)) return { id, position, role: "user", hidden: true, content: [], unknown: source };

	const unknown: Fields = Object.fromEntries(
		Object.entries(source).filter(([key, value]) => !KNOWN_FIELDS.has(key) && value !== undefined)
	);
	const parts = Array.isArray(source.parts) ? source.parts : [];
	const unknownParts: unknown[] = [];
	const answer: MessagePart[] = [];
	const thoughts: ReasoningPart[] = [];
	const sketches: ImagePart[] = [];

	for (const part of parts) {
		if (!isFields(part)) {
			unknownParts.push(part);
			continue;
		}
		const text = asText(part.text);
		const signature = readBytes(part.thoughtSignature, part._thoughtSignatureRef);
		if (part.thought && text) {
			const detail = isFields(part.reasoningDetail) ? { detail: part.reasoningDetail } : {};
			thoughts.push({ type: "reasoning", text, ...detail });
		} else if (text || signature) {
			answer.push({ type: "text", text, ...(signature ? { signature } : {}) });
		}
		if (isFields(part.inlineData) && asText(part.inlineData.data)) {
			const image = readImage(
				{ ...part.inlineData, base64: part.inlineData.data, thought: part.thought },
				signature
			);
			(image.fromReasoning ? sketches : answer).push(image);
		}
		answer.push(...readAttachments(part.attachments, options));
	}
	if (source.parts !== undefined && !Array.isArray(source.parts)) unknownParts.push(source.parts);
	if (unknownParts.length > 0) unknown.parts = unknownParts;
	const thinking = asText(source.thinking);
	// Some versions stored a Gemini model's thoughts while thinking was off, without showing them.
	if (!thinking && thoughts.length > 0) unknown.unshownReasoning = thoughts;

	for (const entry of Array.isArray(source.generatedImages) ? source.generatedImages : []) {
		const fields = isFields(entry) ? entry : {};
		const image = readImage(fields, readBytes(fields.thoughtSignature, fields._thoughtSignatureRef));
		if (!image.data) options.onLostMedia?.();
		if (image.data || !options.onLostMedia) (image.fromReasoning ? sketches : answer).push(image);
	}

	return {
		id,
		position,
		role: source.role === "model" || source.role === "assistant" ? "assistant" : "user",
		content: [...readReasoning(thinking, thoughts), ...sketches, ...answer],
		...(source.personalityid !== undefined ? { personalityid: String(source.personalityid) } : {}),
		...(source.hidden ? { hidden: true } : {}),
		...(source.interrupted ? { interrupted: true } : {}),
		...(typeof source.roundIndex === "number" ? { roundIndex: source.roundIndex } : {}),
		...(asText(source.originModel) ? { originModel: asText(source.originModel) } : {}),
		...(asText(source.groundingContent) ? { grounding: asText(source.groundingContent) } : {}),
		...(isFields(source.debugInfo) ? { debugInfo: source.debugInfo as unknown as ChatMessage["debugInfo"] } : {}),
		...(Object.keys(unknown).length > 0 ? { unknown } : {})
	};
}

/** Reasoning was saved as one text, as thought parts, or as both. `thinking` is what the user was shown. */
function readReasoning(thinking: string, thoughts: ReasoningPart[]): ReasoningPart[] {
	if (!thinking) return [];
	if (thoughts.map((part) => part.text).join("") === thinking) return thoughts;
	return [{ type: "reasoning", text: thinking }, ...thoughts.filter((part) => !thinking.includes(part.text))];
}

/** A value was stored in place, or as a reference either beside it (in memory) or in its place (in a synced row). */
function readBytes(value: unknown, reference: unknown): string | BlobReference | undefined {
	if (asText(value)) return asText(value);
	if (isBlobReference(value)) return value;
	return isBlobReference(reference) ? reference : undefined;
}

function readImage(image: Fields, signature: string | BlobReference | undefined): ImagePart {
	return {
		type: "image",
		mimeType: asText(image.mimeType) || "image/png",
		data: readBytes(image.base64, image._blobRef) ?? "",
		...(image.thought ? { fromReasoning: true } : {}),
		...(signature ? { signature } : {})
	};
}

function readAttachments(attachments: unknown, options: ConvertOptions): FilePart[] {
	if (typeof attachments !== "object" || attachments === null) return [];
	// Object.values reads arrays, real FileLists, and the {"0": {}} a FileList turned into in old JSON exports.
	return Object.values(attachments).flatMap((attachment) => {
		const file = readAttachment(attachment);
		if (!file) options.onLostMedia?.();
		return file ?? [];
	});
}

function readAttachment(attachment: unknown): FilePart | null {
	if (typeof attachment !== "object" || attachment === null) return null;
	const fields = attachment as Fields;
	const base = {
		type: "file" as const,
		name: asText(fields.name) || "attachment",
		lastModified: typeof fields.lastModified === "number" ? fields.lastModified : 0
	};
	const mimeType = asText(fields.mimeType) || asText(fields.type) || "application/octet-stream";

	const reference = [fields.base64, fields._blobRef].find(isBlobReference);
	if (attachment instanceof Blob && (attachment.size > 0 || !reference)) {
		return { ...base, mimeType, size: attachment.size, data: attachment };
	}
	// Placeholders for media in cloud storage were stored with size 0.
	if (reference) return { ...base, mimeType, size: reference.size, data: reference };
	if (typeof fields.base64 !== "string") return null;
	try {
		const data = base64ToBlob(fields.base64, mimeType);
		return { ...base, mimeType, size: data.size, data };
	} catch {
		return null;
	}
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
	return new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: mimeType });
}
