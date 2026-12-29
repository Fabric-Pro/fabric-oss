/**
 * Dropbox document folders, read through Dropbox's v2 API as the person who
 * connected the folder, with their own `DROPBOX` connection. Each request
 * takes its token from the shared token helper, by connection id, reusing it
 * for up to 50 seconds, so a long read picks up a refreshed token rather than
 * failing midway.
 *
 * A folder's `driveId` is the reader's root namespace, sent with every files
 * request so paths resolve the same way for a personal and a team account.
 */

import { resolveOwnWorkflowIntegrationForProvider } from "@repo/database";
import { createCachedTokenClient } from "../drive-shared";
import {
	type DropboxClient,
	type DropboxFolderEntry,
	type DropboxRoot,
	downloadDropboxFile,
	getDropboxAccountRoot,
	getDropboxItemDetails,
	listDropboxFolderChildren,
	listDropboxFolderTree,
	lookupDropboxItemsInFolder,
} from "../dropbox/drive-folder";
import {
	getDropboxAccessToken,
	isDropboxNotConnectedError,
} from "../dropbox/token";
import type {
	DocumentFolderConnection,
	DocumentFolderDriveAdapter,
} from "./adapter";

function dropboxClient(connection: DocumentFolderConnection): DropboxClient {
	return createCachedTokenClient(() =>
		getDropboxAccessToken({
			userId: connection.userId,
			organizationId: connection.organizationId,
			connectionId: connection.connectionId,
		}),
	);
}

export const dropboxDocumentFolderAdapter: DocumentFolderDriveAdapter = {
	async resolveOwnConnection({ userId, organizationId }) {
		// The person's own connection only, never the OAuth app's row or one
		// shared with the organization. There is no scope check: Dropbox
		// refuses a token without the read scopes with a 401, which already
		// reads as Reconnect, and never lists a folder as empty instead.
		const own = await resolveOwnWorkflowIntegrationForProvider(
			"DROPBOX",
			userId,
			organizationId,
		);
		if (!own) {
			return { status: "not_connected" };
		}
		return {
			status: "connected",
			connection: { userId, organizationId, connectionId: own.id },
		};
	},

	getItemDetails(connection, { driveId, itemId }) {
		return getDropboxItemDetails(dropboxClient(connection), {
			driveId,
			itemId,
		});
	},

	listFolderTree(connection, { driveId, itemId }, options) {
		return listDropboxFolderTree(dropboxClient(connection), {
			driveId,
			itemId,
			onProgress: options?.onProgress,
		});
	},

	lookupItemsInFolder(
		connection,
		{ driveId, folderItemId, itemIds, includeVersion },
		options,
	) {
		return lookupDropboxItemsInFolder(dropboxClient(connection), {
			driveId,
			folderItemId,
			itemIds,
			...(includeVersion ? { includeVersion } : {}),
			onProgress: options?.onProgress,
		});
	},

	downloadFile(connection, { driveId, itemId, maxBytes }) {
		return downloadDropboxFile(dropboxClient(connection), {
			driveId,
			itemId,
			maxBytes,
		});
	},

	isNotConnectedError: isDropboxNotConnectedError,
};

/** The Dropbox picker's one place: the reader's root namespace and its name. */
export function browseDropboxRoot(
	connection: DocumentFolderConnection,
): Promise<DropboxRoot> {
	return getDropboxAccountRoot(dropboxClient(connection));
}

/**
 * One level of the Dropbox picker: a folder's folders and files. An empty
 * `folderId` opens the root, whose folders can be connected but which cannot
 * be connected itself.
 */
export function browseDropboxFolder(
	connection: DocumentFolderConnection,
	folder: { driveId: string; folderId: string; maxItems?: number },
): Promise<{ items: DropboxFolderEntry[]; truncated: boolean }> {
	return listDropboxFolderChildren(dropboxClient(connection), folder);
}
