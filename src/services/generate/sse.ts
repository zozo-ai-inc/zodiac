export interface ServerSentEvent {
	event: string;
	data: string;
}

/** Reads a server-sent event stream. Comments, which servers send to keep the connection open, are skipped. */
export async function* readServerSentEvents(
	response: Response,
	signal?: AbortSignal
): AsyncGenerator<ServerSentEvent, void, void> {
	if (!response.body) return;
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (true) {
			signal?.throwIfAborted();
			const { value, done } = await reader.read();
			buffer += done ? decoder.decode() + "\n\n" : decoder.decode(value, { stream: true });
			// A chunk can end between the two characters of a line break, so a trailing \r waits for the next one.
			buffer = buffer.replace(/\r\n/g, "\n");
			let end: number;
			while ((end = buffer.indexOf("\n\n")) !== -1) {
				const parsed = parseEvent(buffer.slice(0, end));
				buffer = buffer.slice(end + 2);
				if (parsed) yield parsed;
			}
			if (done) return;
		}
	} finally {
		// Stops the download when the caller leaves early; a finished stream ignores it.
		void reader.cancel().catch(() => undefined);
	}
}

function parseEvent(block: string): ServerSentEvent | null {
	let event = "message";
	const data: string[] = [];
	for (const line of block.split("\n")) {
		const match = line.match(/^(event|data): ?(.*)$/);
		if (match?.[1] === "event") event = match[2].trim();
		else if (match) data.push(match[2]);
	}
	return data.length > 0 ? { event, data: data.join("\n") } : null;
}
