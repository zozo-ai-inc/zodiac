interface PendingSaveBase {
	/** Assigned by IndexedDB, in the order the changes were made. */
	id: number;
	userId: string;
	keyId: string;
	/** The chat or persona it changes. */
	entityId: string;
}

export interface EncryptedRow {
	encrypted_data: string;
	iv: string;
}

export interface MessageUpsert extends EncryptedRow {
	id: string;
	position: number;
	/** The version it replaces, or null for a new message. */
	base_iv: string | null;
}

/** The arguments of the database function save_synced_chat. */
export interface ChatSaveRequest {
	p_chat_id: string;
	p_encrypted_data?: string;
	p_iv?: string;
	p_base_iv?: string;
	p_create: boolean;
	p_upserts: MessageUpsert[];
	p_deletes: Array<{ id: string; base_iv: string | null }>;
}

export interface PendingChatSave extends PendingSaveBase {
	kind: "chat";
	request: ChatSaveRequest;
	/** The chat's details before the change, encrypted, to tell what it changed about them. */
	baseDetails?: EncryptedRow;
	/** Messages whose change is dropped without telling the user when they changed elsewhere. */
	quietIds: string[];
	/** Media nothing refers to any more once this has been uploaded. */
	replacedBlobIds: string[];
}

export interface PendingPersonaSave extends PendingSaveBase, EncryptedRow {
	kind: "persona";
	/** It was created by this change, so it does not have to exist in the cloud. */
	isNew: boolean;
}

export type PendingSave = PendingChatSave | PendingPersonaSave;
