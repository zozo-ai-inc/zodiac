import type { ChatMessage } from "../../src/types/ChatMessage";
import type { MessageFacts } from "./storedSamples";

const inline = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** What a user sees of a message. describeOldMessage() says the same of one in the old format. */
export async function describeMessage(message: ChatMessage): Promise<MessageFacts> {
	const images = message.content.filter((part) => part.type === "image");
	const files = message.content.filter((part) => part.type === "file");
	return {
		sender: message.role === "user" ? "user" : (message.personalityid ?? "unknown"),
		text: message.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
		reasoning: message.content.map((part) => (part.type === "reasoning" ? part.text : "")).join(""),
		reasoningImages: images.filter((part) => part.fromReasoning).map((part) => inline(part.data)),
		images: images.filter((part) => !part.fromReasoning).map((part) => inline(part.data)),
		files: await Promise.all(
			files.map(async (part) => ({
				name: part.name,
				type: part.mimeType,
				lastModified: part.lastModified,
				base64:
					part.data instanceof Blob
						? Buffer.from(await part.data.arrayBuffer()).toString("base64")
						: inline(part.data)
			}))
		),
		signatures: message.content.flatMap((part) =>
			(part.type === "text" || (part.type === "image" && !part.fromReasoning)) && part.signature
				? [inline(part.signature)]
				: []
		),
		grounding: message.grounding ?? "",
		hidden: !!message.hidden,
		interrupted: !!message.interrupted,
		round: message.roundIndex ?? null,
		model: message.originModel ?? null,
		requestSlugs: message.debugInfo?.requestSlugs ?? []
	};
}
