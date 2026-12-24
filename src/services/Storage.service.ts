import type { LibraryStorage } from "../types/LibraryStorage";
import { isCloudStorageOn } from "./CloudAccount.service";
import { cloudStorage } from "./CloudStorage.service";
import { deviceStorage } from "./DeviceStorage.service";

/** Where the user's library is. The one place that decides it; ask again each time, since the library can move. */
export function getStorage(): LibraryStorage {
	return isCloudStorageOn() ? cloudStorage : deviceStorage;
}
