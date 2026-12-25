/**
 * Loads the parts of a message that Cloud Storage keeps in encrypted storage. Everything returned was either in the message
 * already or is downloaded and decrypted; BlobStore caches it, so loading something twice is cheap.
 */
import { downloadDecryptedBlob, uint8ArrayToBase64 } from "../services/BlobStore.service";
import { isBlobReference, type BlobReference } from "../types/BlobReference";
import type { FilePart, ImagePart } from "../types/ChatMessage";

const downloads = new Map<string, ReturnType<typeof downloadDecryptedBlob>>();

/** Shares one download between everything that asks for the same blob at once. Null when it cannot be loaded. */
async function load(reference: BlobReference): Promise<Uint8Array | null> {
	try {
		let download = downloads.get(reference.blobId);
		if (!download) {
			download = downloadDecryptedBlob(reference).finally(() => downloads.delete(reference.blobId));
			downloads.set(reference.blobId, download);
		}
		return (await download).data;
	} catch (error) {
		console.error(`Failed to load blob ${reference.blobId}:`, error);
		return null;
	}
}

/** An image's base64, or "" when it cannot be loaded. */
export async function loadImageData(image: Pick<ImagePart, "data">): Promise<string> {
	if (typeof image.data === "string") return image.data;
	const bytes = await load(image.data);
	return bytes ? uint8ArrayToBase64(bytes) : "";
}

/** An attachment as a file, or null when it cannot be loaded. */
export async function loadFile(part: FilePart): Promise<File | null> {
	const data = isBlobReference(part.data) ? await load(part.data) : part.data;
	if (!data) return null;
	return new File([data as BlobPart], part.name, { type: part.mimeType, lastModified: part.lastModified });
}

export async function loadSignature(signature: string | BlobReference | undefined): Promise<string | undefined> {
	if (!isBlobReference(signature)) return signature;
	const bytes = await load(signature);
	return bytes ? new TextDecoder().decode(bytes) : undefined;
}
