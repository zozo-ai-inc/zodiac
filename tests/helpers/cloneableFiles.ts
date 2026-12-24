import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { vi } from "vitest";

/**
 * jsdom's File turns into `{}` when structured-cloned, which is how IndexedDB stores it. Node's own File survives, as a
 * browser's does. Call it in beforeAll of tests that store attachments; pair it with vi.unstubAllGlobals().
 */
export function useCloneableFiles(): void {
	class NodeFileReader {
		result: string | null = null;
		error: unknown = null;
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		readAsDataURL(blob: Blob): void {
			blob.arrayBuffer().then(
				(buffer) => {
					this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
					this.onload?.();
				},
				(error: unknown) => {
					this.error = error;
					this.onerror?.();
				}
			);
		}
	}
	vi.stubGlobal("File", NodeFile);
	vi.stubGlobal("Blob", NodeBlob);
	vi.stubGlobal("FileReader", NodeFileReader);
}
