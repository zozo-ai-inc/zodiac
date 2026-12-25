/** What the user has set up for the next message, apart from its text. */

import type { ComposerState } from "../types/Message";
import { createStateStore } from "../utils/stateStore";

const composerStore = createStateStore<ComposerState>("composer-changed", {
	isWebSearchEnabled: false,
	imageMode: null,
	attachments: []
});

export const getComposer = composerStore.get;
export const updateComposer = composerStore.set;
/** Calls back after any of these changes, whatever changed it. Returns a function that stops it. */
export const onComposerChange = composerStore.onChange;
