/** The JSON form of a message, used for rows in the cloud and takeouts. Media is base64, or a reference to encrypted storage. */
import { isBlobReference, type BlobReference } from "../types/BlobReference";
import type { ChatMessage, FilePart, MessagePart } from "../types/ChatMessage";
import { base64ToBlob, convertLegacyMessage, type ConvertOptions } from "./legacyMessage";

export const MESSAGE_FORMAT = 2;

export type JsonMessagePart =
	| Exclude<MessagePart, FilePart>
	| (Omit<FilePart, "data"> & { data: string | BlobReference });

/** The id and position are not part of it: they are stored next to it. */
export type JsonMessage = Omit<ChatMessage, "id" | "position" | "content"> & {
	format: typeof MESSAGE_FORMAT;
	content: JsonMessagePart[];
};

/** Takes bytes out of a message by storing them elsewhere. Returns null to leave them in it. */
export type StoreBytes = (bytes: Uint8Array<ArrayBuffer>, mimeType: string) => Promise<BlobReference | null>;

export async function messageToJson(message: ChatMessage, store: StoreBytes = async () => null): Promise<JsonMessage> {
	const { id: _id, position: _position, content, ...fields } = message;
	const signatureToJson = async <T extends { signature?: string | BlobReference }>(part: T): Promise<T> => {
		if (typeof part.signature !== "string") return part;
		const reference = await store(new TextEncoder().encode(part.signature), "text/plain;charset=utf-8");
		return reference ? { ...part, signature: reference } : part;
	};

	const parts = await Promise.all(
		content.map(async (part): Promise<JsonMessagePart> => {
			if (part.type === "text") return await signatureToJson(part);
			if (part.type === "image") {
				const signed = await signatureToJson(part);
				if (typeof part.data !== "string" || !part.data) return signed;
				return { ...signed, data: (await store(base64ToBytes(part.data), part.mimeType)) ?? part.data };
			}
			if (part.type === "file") {
				if (isBlobReference(part.data)) return { ...part, data: part.data };
				const bytes = new Uint8Array(await part.data.arrayBuffer());
				return { ...part, data: (await store(bytes, part.mimeType)) ?? bytesToBase64(bytes) };
			}
			return part;
		})
	);
	return { format: MESSAGE_FORMAT, ...fields, content: parts };
}

/** Reads a message's JSON, whichever version wrote it. Throws only when an attachment's base64 is corrupt. */
export function messageFromJson(json: unknown, id: string, position: number, options?: ConvertOptions): ChatMessage {
	if ((json as Partial<JsonMessage> | null)?.format !== MESSAGE_FORMAT) {
		return convertLegacyMessage(json, id, position, options);
	}
	const { format: _format, content, ...fields } = json as JsonMessage;
	return {
		...fields,
		id,
		position,
		content: content.map((part): MessagePart => {
			if (part.type !== "file") return part;
			return {
				...part,
				data: typeof part.data === "string" ? base64ToBlob(part.data, part.mimeType) : part.data
			};
		})
	};
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

export function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	// String.fromCharCode takes one argument per byte, and a call can only take so many.
	for (let start = 0; start < bytes.length; start += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
	}
	return btoa(binary);
}
