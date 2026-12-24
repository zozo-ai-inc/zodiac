import type { GenerateReply, GenerateRequest, ReplyImage, ReplyPart } from "../../types/Generate";
import type { ReasoningDetailMetadata } from "../../types/Message";

/** Collects a reply from an adapter and reports every change to the caller. */
export class ReplyBuilder {
	private content: ReplyPart[] = [];
	private grounding = "";
	private finish: Pick<GenerateReply, "finishReason" | "blockReason"> = {};

	constructor(private readonly request: Pick<GenerateRequest, "onRequestId" | "onUpdate" | "thinking">) {}

	requestId(id: unknown): void {
		if (typeof id === "string" && id) this.request.onRequestId?.(id);
	}

	/** A signature covers exactly the text it came with, so signed text stays a part of its own. */
	async text(delta: string, signature?: string): Promise<void> {
		if (!delta) return;
		const last = this.content.at(-1);
		if (last?.type === "text" && !last.signature && !signature) last.text += delta;
		else this.content.push({ type: "text", text: delta, ...(signature ? { signature } : {}) });
		await this.changed();
	}

	/** Ignored while thinking is off: some models think anyway, and the user asked not to see it. */
	async reasoning(delta: string): Promise<void> {
		if (!delta || !this.request.thinking?.enabled) return;
		const last = this.content.at(-1);
		if (last?.type === "reasoning") last.text += delta;
		else this.content.push({ type: "reasoning", text: delta });
		await this.changed();
	}

	/** Splits the streamed reasoning into the provider's blocks, when those are the same text. */
	describeReasoning(blocks: Array<{ text: string; detail: ReasoningDetailMetadata }>): void {
		const details = blocks.filter((block) => block.text);
		const reasoning = this.current().reasoning;
		if (!reasoning || details.map((block) => block.text).join("") !== reasoning) return;
		this.content = [
			...details.map(({ text, detail }): ReplyPart => ({ type: "reasoning", text, detail })),
			...this.content.filter((part) => part.type !== "reasoning")
		];
	}

	async image(image: Omit<ReplyImage, "type">): Promise<void> {
		if (image.fromReasoning && !this.request.thinking?.enabled) return;
		this.content.push({ type: "image", ...image });
		await this.changed();
	}

	async groundedBy(html: string): Promise<void> {
		this.grounding = html;
		await this.changed();
	}

	/** The provider is answering again from the beginning. */
	async restart(): Promise<void> {
		this.content = [];
		this.grounding = "";
		this.finish = {};
		await this.changed();
	}

	finished(finishReason: GenerateReply["finishReason"], blockReason?: string): void {
		this.finish = { finishReason, ...(blockReason ? { blockReason } : {}) };
	}

	current(): GenerateReply {
		const join = (type: "text" | "reasoning") =>
			this.content.map((part) => (part.type === type ? part.text : "")).join("");
		return {
			content: this.content.map((part) => ({ ...part })),
			text: join("text"),
			reasoning: join("reasoning"),
			grounding: this.grounding,
			...this.finish
		};
	}

	private async changed(): Promise<void> {
		await this.request.onUpdate?.(this.current());
	}
}
