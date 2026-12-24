import type { ChatMessage, FilePart, ImagePart } from "../types/ChatMessage";
import { createMessageId } from "./messageIds";

/** A message that has not been given a place in a chat yet. */
export type NewMessage = Omit<ChatMessage, "id" | "position"> & Partial<Pick<ChatMessage, "id">>;

/** Whether two versions of a message show the same thing. Media is compared by size, wherever its bytes are kept. */
export function hasSameContent(a: ChatMessage, b: ChatMessage): boolean {
	const describe = ({ role, personalityid, hidden, content }: ChatMessage) => [
		role,
		personalityid,
		!!hidden,
		content.map((part) => {
			if (part.type === "text" || part.type === "reasoning") return [part.type, part.text];
			const size = typeof part.data === "string" ? base64Size(part.data) : part.data.size;
			return [part.type, part.mimeType, size, part.type === "file" ? part.name : !!part.fromReasoning];
		})
	];
	return JSON.stringify(describe(a)) === JSON.stringify(describe(b));
}

/** How many bytes a base64 string stands for. */
export function base64Size(base64: string): number {
	return Math.floor((base64.length * 3) / 4) - (base64.match(/=*$/)?.[0].length ?? 0);
}

export function withPosition(message: NewMessage, position: number): ChatMessage {
	return { ...message, id: message.id ?? createMessageId(), position };
}

/** What the message says, without reasoning. */
export function messageText(message: Pick<ChatMessage, "content">): string {
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

export function messageReasoning(message: Pick<ChatMessage, "content">): string {
	return message.content.map((part) => (part.type === "reasoning" ? part.text : "")).join("");
}

export function messageFiles(message: Pick<ChatMessage, "content">): FilePart[] {
	return message.content.filter((part) => part.type === "file");
}

/** The images that are part of the answer, or those sketched while reasoning. */
export function messageImages(message: Pick<ChatMessage, "content">, fromReasoning = false): ImagePart[] {
	return message.content.filter(
		(part) => part.type === "image" && !!part.fromReasoning === fromReasoning
	) as ImagePart[];
}

export function toFilePart(file: File): FilePart {
	return {
		type: "file",
		name: file.name,
		mimeType: file.type || "application/octet-stream",
		size: file.size,
		lastModified: file.lastModified,
		data: file
	};
}
