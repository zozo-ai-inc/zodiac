import { BUNDLED_MODEL_CATALOG } from "../backend-contract/bundled-model-catalog";
import type { CatalogAttachmentRule, ModelCatalog } from "../backend-contract/model-catalog";

export type AttachmentValidationFailureReason = "unsupported" | "mime-mismatch" | "too-large" | "absolute-too-large";

export type AttachmentPolicy = CatalogAttachmentRule;

export interface AttachmentValidationSuccess {
	ok: true;
	policy: AttachmentPolicy;
	extension: string;
}

export interface AttachmentValidationFailure {
	ok: false;
	reason: AttachmentValidationFailureReason;
	extension?: string;
	expectedMimeTypes?: string[];
	maxBytes?: number;
	message: string;
}

export type AttachmentValidationResult = AttachmentValidationSuccess | AttachmentValidationFailure;

const KIB = 1024;
const MIB = 1024 * 1024;

// Set by the backend, which enforces the same rules; all of these are replaced when a newer catalog is applied.
export let MAX_ATTACHMENTS = 0;
/** No file may exceed this, whatever its type allows. */
export let MAX_ATTACHMENT_BYTES = 0;
export let SUPPORTED_ACCEPT_ATTRIBUTE = "";
export let SUPPORTED_TYPES_LABEL = "";
let policyByExtension = new Map<string, AttachmentPolicy>();

const typesLabelFormatter = new Intl.ListFormat("en", { type: "conjunction" });

export function applyAttachmentLimits({ maxFiles, maxBytes, rules }: ModelCatalog["attachments"]): void {
	MAX_ATTACHMENTS = maxFiles;
	MAX_ATTACHMENT_BYTES = maxBytes;
	SUPPORTED_ACCEPT_ATTRIBUTE = [
		...new Set([...rules.flatMap((rule) => rule.extensions), ...rules.flatMap((rule) => rule.mimeTypes)])
	].join(",");
	SUPPORTED_TYPES_LABEL = `${typesLabelFormatter.format(rules.map((rule) => rule.label))} files`;
	policyByExtension = new Map(rules.flatMap((rule) => rule.extensions.map((extension) => [extension, rule])));
}

applyAttachmentLimits(BUNDLED_MODEL_CATALOG.attachments);

export function isSupportedFileType(file: File): boolean {
	return validateAttachmentFile(file).ok;
}

export function validateAttachmentFile(file: File): AttachmentValidationResult {
	const displayName = getDisplayName(file);
	const extension = getExtension(file.name);
	if (!extension) {
		return {
			ok: false,
			reason: "unsupported",
			message: `${displayName} has no supported file extension. Supported types: ${SUPPORTED_TYPES_LABEL}.`
		};
	}

	const policy = policyByExtension.get(`.${extension}`);
	if (!policy) {
		return {
			ok: false,
			reason: "unsupported",
			extension,
			message: `${displayName} uses .${extension}, which is not supported. Supported types: ${SUPPORTED_TYPES_LABEL}.`
		};
	}

	const mimeType = file.type.trim().toLowerCase();
	if (!isUnknownMimeType(mimeType) && !policy.mimeTypes.includes(mimeType)) {
		return {
			ok: false,
			reason: "mime-mismatch",
			extension,
			expectedMimeTypes: policy.mimeTypes,
			message: `${displayName} must be a .${extension} file with ${formatMimeTypes(policy.mimeTypes)}.`
		};
	}

	if (file.size > MAX_ATTACHMENT_BYTES) {
		return {
			ok: false,
			reason: "absolute-too-large",
			extension,
			maxBytes: MAX_ATTACHMENT_BYTES,
			message: `${displayName} exceeds the ${formatBytes(MAX_ATTACHMENT_BYTES)} attachment cap.`
		};
	}

	if (file.size > policy.maxBytes) {
		return {
			ok: false,
			reason: "too-large",
			extension,
			maxBytes: policy.maxBytes,
			message: `${displayName} exceeds the ${formatBytes(policy.maxBytes)} limit for ${policy.label} files.`
		};
	}

	return { ok: true, policy, extension };
}

export function getAttachmentValidationSummary(
	files: ArrayLike<File> | Iterable<File>,
	maxAttachments = MAX_ATTACHMENTS
): {
	ok: boolean;
	errors: AttachmentValidationFailure[];
	tooMany: boolean;
} {
	const fileList = Array.from(files);
	const errors = fileList
		.map(validateAttachmentFile)
		.filter((result): result is AttachmentValidationFailure => !result.ok);
	return {
		ok: fileList.length <= maxAttachments && errors.length === 0,
		errors,
		tooMany: fileList.length > maxAttachments
	};
}

export function getFileSignature(file: File): string {
	const safeType = file.type || "application/octet-stream";
	return `${file.name}::${file.size}::${safeType}::${file.lastModified}`;
}

export function formatFileListForToast(fileNames: string[]): string {
	if (fileNames.length === 1) {
		return fileNames[0];
	}
	return fileNames.map((name) => `• ${name}`).join("\n");
}

export function formatBytes(bytes: number): string {
	if (bytes % MIB === 0) {
		return `${bytes / MIB} MB`;
	}
	if (bytes % KIB === 0) {
		return `${bytes / KIB} KB`;
	}
	return `${bytes} bytes`;
}

function getDisplayName(file: File): string {
	return file.name?.trim() ? file.name : "Unnamed file";
}

function getExtension(name: string): string | undefined {
	if (!name.includes(".")) {
		return undefined;
	}
	return name.split(".").pop()?.toLowerCase();
}

function formatMimeTypes(mimeTypes: string[]): string {
	if (mimeTypes.length === 1) {
		return mimeTypes[0];
	}
	return mimeTypes.slice(0, -1).join(", ") + " or " + mimeTypes[mimeTypes.length - 1];
}

function isUnknownMimeType(mimeType: string): boolean {
	return mimeType === "" || mimeType === "application/octet-stream";
}
