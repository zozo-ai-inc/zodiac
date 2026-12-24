/** The rendered element of a message, if it is on the page. */
export function findMessageElement(messageId: string): HTMLElement | null {
	return document.querySelector<HTMLElement>(`.message-container [data-message-id=${JSON.stringify(messageId)}]`);
}

/** Takes messages off the page, with any round block that has none left. */
export function removeMessageElements(messageIds: Iterable<string>): void {
	for (const id of messageIds) findMessageElement(id)?.remove();
	for (const block of document.querySelectorAll(".message-container .round-block")) {
		if (!block.querySelector("[data-message-id]")) block.remove();
	}
}
