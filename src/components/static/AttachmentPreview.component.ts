import { getFileSignature, validateAttachmentFile } from "../../utils/attachments";
import { getComposer, updateComposer } from "../../services/Composer.service";

function removeAttachment(file: File): void {
	const signature = getFileSignature(file);
	updateComposer({ attachments: getComposer().attachments.filter((other) => getFileSignature(other) !== signature) });
}

export const attachmentPreviewElement = (file: File) => {
	const container = document.createElement("div");
	container.classList.add("attachment-container");
	container.dataset.attachmentSignature = getFileSignature(file);

	// Check if this file is from chat history
	const isFromChatHistory = (file as any)._fromChatHistory === true;
	const validation = validateAttachmentFile(file);
	const policy = validation.ok ? validation.policy : null;
	const isImageAttachment = !!policy?.mimeTypes.some((mimeType) => mimeType.startsWith("image/"));
	const isPreviewableFile = !!policy;

	if (isImageAttachment) {
		const reader = new FileReader();
		reader.onload = (e) => {
			const removeButton = document.createElement("button");
			removeButton.classList.add("btn-textual", "material-symbols-outlined", "btn-remove-attachment");
			removeButton.addEventListener("click", () => removeAttachment(file));
			removeButton.textContent = "close";
			const img = document.createElement("img");
			img.src = e.target!.result as string;
			img.alt = file.name;
			container.appendChild(img);

			// Add "Local" badge if from chat history
			if (isFromChatHistory) {
				const badge = document.createElement("span");
				badge.classList.add("history-image-badge");
				badge.textContent = "Local";
				container.appendChild(badge);
			}

			container.appendChild(removeButton);
		};
		reader.readAsDataURL(file);
	}
	//text-like and pdf files
	else if (isPreviewableFile) {
		container.classList.add("attachment-preview-container");
		const removeButton = document.createElement("button");
		removeButton.classList.add("btn-textual", "material-symbols-outlined", "btn-remove-attachment");
		removeButton.addEventListener("click", () => removeAttachment(file));
		removeButton.textContent = "close";
		const fileIcon = document.createElement("span");
		const fileDetailsDiv = document.createElement("div");
		const fileName = document.createElement("span");
		const fileType = document.createElement("span");
		fileName.textContent = file.name;
		fileType.textContent = file.type || policy.label;
		fileName.classList.add("attachment-name");
		fileType.classList.add("attachment-type");
		fileIcon.classList.add("material-symbols-outlined", "attachment-icon");
		fileIcon.textContent = "text_snippet";
		fileDetailsDiv.classList.add("attachment-details");
		fileDetailsDiv.appendChild(fileName);
		fileDetailsDiv.appendChild(fileType);
		container.appendChild(fileIcon);
		container.appendChild(fileDetailsDiv);
		container.appendChild(removeButton);
	}

	return container;
};
