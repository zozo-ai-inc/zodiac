import { vi } from "vitest";

/** Stands in for the network. The body arrives in the given pieces, so a test decides where a stream is cut. */
export function stubFetch(body: string | Array<string | Uint8Array> | object, status = 200) {
	const pieces = Array.isArray(body) ? body : [typeof body === "string" ? body : JSON.stringify(body)];
	const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const piece of pieces) {
					controller.enqueue(typeof piece === "string" ? encoder.encode(piece) : piece);
				}
				controller.close();
			}
		});
		return new Response(stream, { status });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}
