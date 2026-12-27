import { dispatchAppEvent } from "../events";
import type { LibraryStorage } from "../types/LibraryStorage";
import { isCloudStorageOn, LibraryMovedError } from "./CloudAccount.service";
import { cloudStorage } from "./CloudStorage.service";
import { deviceStorage } from "./DeviceStorage.service";
import { followMovedLibrary } from "./LibraryMove.service";

/**
 * Makes a change in the cloud. When it is refused because another tab or device moved the library, this follows it there
 * and makes the change again. The library is on this device when another tab of this browser moved it. Otherwise what the
 * change is about does not exist here, which `isHere` tells, and the change fails.
 */
async function changeInCloud<T>(
	change: (storage: LibraryStorage) => Promise<T>,
	isHere: () => Promise<unknown>
): Promise<T> {
	try {
		return await change(cloudStorage);
	} catch (error) {
		if (!(error instanceof LibraryMovedError)) throw error;
	}
	const hasLeft = await followMovedLibrary();
	try {
		// The move failed and the library stayed, or it was set up again and has to be unlocked, which this then says.
		if (isCloudStorageOn()) return await change(cloudStorage);
		if (!(await isHere())) throw new LibraryMovedError();
		return await change(deviceStorage);
	} finally {
		// Only now, so that what is shown next includes the change.
		if (hasLeft) dispatchAppEvent("library-moved", { enabled: false });
	}
}

const followedCloudStorage = (): LibraryStorage => ({
	...cloudStorage,
	createChat: (chat) =>
		changeInCloud(
			(storage) => storage.createChat(chat),
			async () => true
		),
	changeChat: (id, change, loaded) =>
		changeInCloud(
			(storage) => storage.changeChat(id, change, loaded),
			() => deviceStorage.getChat(id)
		),
	deleteChat: (id) =>
		changeInCloud(
			(storage) => storage.deleteChat(id),
			() => deviceStorage.getChat(id)
		),
	savePersona: (persona, options) =>
		changeInCloud(
			(storage) => storage.savePersona(persona, options),
			async () => options?.isNew || (await deviceStorage.getPersona(persona.id))
		),
	deletePersona: (id) =>
		changeInCloud(
			(storage) => storage.deletePersona(id),
			() => deviceStorage.getPersona(id)
		)
});

/** Where the user's library is. The one place that decides it; ask again each time, since the library can move. */
export function getStorage(): LibraryStorage {
	return isCloudStorageOn() ? followedCloudStorage() : deviceStorage;
}
