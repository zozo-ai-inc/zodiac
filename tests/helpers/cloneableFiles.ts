import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { vi } from "vitest";

const nodeClone = globalThis.structuredClone;

/** Node 22 clones a File to a Blob without its name and date. This makes it a File again, also in arrays and objects. */
function cloneWithFiles<T>(value: T, options?: StructuredSerializeOptions): T {
	const seen = new Set<unknown>();
	const restore = (source: any, clone: any): any => {
		if (source instanceof NodeFile) {
			if (clone instanceof NodeFile) return clone;
			return new NodeFile([clone], source.name, { type: source.type, lastModified: source.lastModified });
		}
		if (typeof source !== "object" || source === null || ArrayBuffer.isView(source) || seen.has(source))
			return clone;
		seen.add(source);
		for (const key of Object.keys(source)) {
			const restored = restore(source[key], clone[key]);
			if (restored !== clone[key]) clone[key] = restored;
		}
		return clone;
	};
	return restore(value, nodeClone(value, options));
}

/**
 * jsdom's File turns into `{}` when structured-cloned, which is how IndexedDB stores it. Node's own File is stored
 * whole, as a browser's is. Call it in beforeAll of tests that store attachments; pair it with vi.unstubAllGlobals().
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
	vi.stubGlobal("structuredClone", cloneWithFiles);
}
