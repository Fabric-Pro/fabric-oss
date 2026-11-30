import { ORPCError } from "@orpc/server";
import {
	connectDocumentFolders,
	DOCUMENT_FOLDER_DESCRIPTION_MAX,
	DOCUMENT_FOLDER_MAX_PER_PROJECT,
	type DocumentFolderSelection,
	db,
	type TranscriptFolderDrivePath,
} from "@repo/database";
import {
	browseDropboxRoot,
	browseGoogleDrivePlaces,
	type DocumentFolderConnection,
	DROPBOX_ITEM_ID,
} from "@repo/integrations/document-folders";
import type {
	DriveItemDetailsResult,
	SharePointDriveList,
	SharePointSiteList,
} from "@repo/integrations/microsoft";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import { assertInputOrgMatchesProject } from "../../../../lib/authorized-project-tenant";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	folderConnectRefusal,
	folderDrivePath,
} from "../../lib/folder-connect-refusal";
import {
	callGraph,
	dropbox,
	dropboxNotConnected,
	dropboxReader,
	dropboxUnreachable,
	folderNotFound,
	folderResource,
	folderSourceInput,
	type GraphCaller,
	googleDrive,
	googleDriveNotConnected,
	googleDriveReader,
	googleDriveUnreachable,
	graphCaller,
	graphUnreachable,
	loadEnabledProject,
	microsoftNotConnected,
	projectInput,
	readDropbox,
	readGoogleDrive,
	readGraph,
	recordSyncNotStarted,
	wakeDocumentFolderSync,
} from "./shared";

const TAGS = ["Projects", "Document Folders"];

/** What the picker names; everything stored about the folder comes from Graph. */
interface FolderChoice {
	driveId: string;
	itemId: string;
	/** The SharePoint site the folder was browsed through. */
	siteId?: string | null;
	/** The site's name as the picker showed it; only a search term here. */
	siteName?: string | null;
}

type FolderPlace = Omit<DocumentFolderSelection, "description">;

/** A place with the chosen description; left out, the stored one stays. */
function withDescription(
	place: FolderPlace,
	choice: { description?: string | null },
): DocumentFolderSelection {
	return choice.description === undefined
		? place
		: { ...place, description: choice.description };
}

/**
 * The SharePoint site's name, from Graph: the picker's name is searched for,
 * and the result with the folder's site id names it. Only a label, so a
 * search that cannot confirm it leaves the site unnamed.
 */
async function confirmedSiteName(
	caller: GraphCaller,
	siteId: string,
	searchFor: string | null | undefined,
): Promise<string | null> {
	const query = searchFor?.trim();
	if (!query) {
		return null;
	}
	try {
		const found = await callGraph<SharePointSiteList>(
			caller,
			"search_sharepoint_sites",
			{ query },
		);
		return found.status === "ok"
			? (found.sites.find((site) => site.id === siteId)?.name ?? null)
			: null;
	} catch {
		return null;
	}
}

/**
 * Where a chosen folder is, read from Graph as the caller: which proves they
 * can read it now, as the sync will. Provider, real ids, name, path and web
 * address come from the item; a SharePoint folder's library must be one of
 * its site's, and is named from that list.
 */
async function placeOf(
	caller: GraphCaller,
	choice: FolderChoice,
): Promise<FolderPlace> {
	const unreadable = () =>
		new ORPCError("BAD_REQUEST", {
			message:
				"A chosen folder could not be read. It may have been moved or deleted, or your Microsoft account cannot open it.",
			data: { driveId: choice.driveId, itemId: choice.itemId },
		});

	const found = await readGraph<DriveItemDetailsResult>(
		caller,
		"get_drive_item",
		{ driveId: choice.driveId, itemId: choice.itemId },
	);
	if (found.status === "failed") {
		if (found.httpStatus === 401) {
			throw microsoftNotConnected();
		}
		if (found.httpStatus === 429 || found.httpStatus >= 500) {
			throw graphUnreachable();
		}
		throw unreadable();
	}
	const item = found.item;
	if (!item.isFolder) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Only folders can be connected.",
			data: { driveId: choice.driveId, itemId: choice.itemId },
		});
	}
	if (!item.provider) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Only OneDrive and SharePoint folders can be connected.",
			data: { driveId: choice.driveId, itemId: choice.itemId },
		});
	}
	const drivePath = folderDrivePath(item);
	const place = {
		provider: item.provider,
		driveId: item.driveId,
		itemId: item.id,
		webUrl: item.webUrl,
		drivePath,
	};

	if (item.provider === "onedrive") {
		return {
			...place,
			name: drivePath === "/" ? "OneDrive" : item.name,
			siteId: null,
			siteName: null,
			libraryName: null,
		};
	}

	const siteId = choice.siteId;
	if (!siteId) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Choose a SharePoint folder through its site.",
			data: { driveId: choice.driveId, itemId: choice.itemId },
		});
	}
	const libraries = await readGraph<SharePointDriveList>(
		caller,
		"list_sharepoint_site_drives",
		{ siteId },
	);
	const library =
		libraries.status === "ok"
			? libraries.drives.find((drive) => drive.id === item.driveId)
			: undefined;
	if (!library) {
		throw new ORPCError("BAD_REQUEST", {
			message: "That folder is not in the chosen SharePoint site.",
			data: { driveId: choice.driveId, itemId: choice.itemId },
		});
	}
	return {
		...place,
		name: drivePath === "/" ? library.name : item.name,
		siteId,
		siteName: await confirmedSiteName(caller, siteId, choice.siteName),
		libraryName: library.name,
	};
}

/**
 * The name a Google Drive folder at its drive's root is stored under: the
 * name of the place the picker showed, My Drive or the shared drive, when
 * Google lists it; otherwise the item's own name. Only a label, so a read
 * that fails keeps the item's own name.
 */
async function googleRootName(
	reader: DocumentFolderConnection,
	item: { id: string; name: string },
): Promise<string> {
	try {
		const places = await browseGoogleDrivePlaces(reader);
		if (places.myDrive.id === item.id) {
			return places.myDrive.name;
		}
		return (
			places.sharedDrives.find((drive) => drive.id === item.id)?.name ??
			item.name
		);
	} catch {
		return item.name;
	}
}

/**
 * Where a chosen Google Drive folder is, read as the caller: which proves
 * they can open it now, as the sync will. Its ids, name, path and web
 * address come from Google. `driveId` is a shared drive's id, or the
 * caller's own My Drive root id.
 *
 * Its path and ancestor ids, which the overlap check compares, are Google's
 * when the caller can read up to the drive's root. When they cannot, such as
 * a second editor reconnecting someone else's folder, the stored ones stay:
 * a walk cut short gives neither.
 */
async function googlePlaceOf(
	reader: DocumentFolderConnection,
	choice: { driveId: string; itemId: string },
	stored?: { drivePath: string | null; ancestorIds: string[] },
): Promise<FolderPlace> {
	const found = await readGoogleDrive("folder details", () =>
		googleDrive().getItemDetails(reader, {
			driveId: choice.driveId,
			itemId: choice.itemId,
		}),
	);
	if (found.status === "failed") {
		if (found.httpStatus === 401) {
			throw googleDriveNotConnected();
		}
		if (found.httpStatus === 429 || found.httpStatus >= 500) {
			throw googleDriveUnreachable();
		}
		throw new ORPCError("BAD_REQUEST", {
			message:
				"You cannot open this folder in Google Drive. It may have been moved or deleted, or it is no longer shared with you.",
			data: {
				code: "GOOGLE_DRIVE_FOLDER_UNREADABLE",
				driveId: choice.driveId,
				itemId: choice.itemId,
			},
		});
	}
	const item = found.item;
	if (!item.isFolder) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Only folders can be connected.",
			data: { driveId: choice.driveId, itemId: choice.itemId },
		});
	}
	// The drive's root is its own drive; a folder whose parents the caller
	// cannot see has no path, and is not the root.
	const root = item.id === item.driveId;
	const keepStored = stored !== undefined && item.ancestorIds === undefined;
	return {
		provider: "googledrive",
		driveId: item.driveId,
		itemId: item.id,
		webUrl: item.webUrl,
		drivePath: root ? "/" : keepStored ? stored.drivePath : item.drivePath,
		ancestorIds: keepStored ? stored.ancestorIds : (item.ancestorIds ?? []),
		name: root ? await googleRootName(reader, item) : item.name,
		siteId: null,
		siteName: null,
		libraryName: null,
	};
}

/**
 * Where a chosen Dropbox folder is, read as the caller: which proves they can
 * open it now, as the sync will. `driveId` must be the caller's current root
 * namespace, the one every read of the folder is resolved against, and the
 * folder is named by its Dropbox id. Its name, path and web address come from
 * Dropbox; the path alone decides overlap, so no ancestor ids are kept.
 *
 * The root is not connectable, and neither is a folder Dropbox reports
 * without a path, unless a stored path is being kept on a reconnect.
 *
 * `rootDriveId` reads the caller's root namespace, once per request: it is
 * asked for only after the folder's id passes, so an id that is not a
 * Dropbox id is refused before any Dropbox read.
 */
async function dropboxPlaceOf(
	reader: DocumentFolderConnection,
	rootDriveId: () => Promise<string>,
	choice: { driveId: string; itemId: string },
	stored?: { drivePath: string | null; webUrl: string | null },
): Promise<FolderPlace> {
	const unreadable = () =>
		new ORPCError("BAD_REQUEST", {
			message:
				"You cannot open this folder in Dropbox. It may have been moved or deleted, or it is not in your Dropbox.",
			data: {
				code: "DROPBOX_FOLDER_UNREADABLE",
				driveId: choice.driveId,
				itemId: choice.itemId,
			},
		});
	if (!DROPBOX_ITEM_ID.test(choice.itemId)) {
		throw unreadable();
	}
	if ((await rootDriveId()) !== choice.driveId) {
		throw unreadable();
	}
	const found = await readDropbox("folder details", () =>
		dropbox().getItemDetails(reader, {
			driveId: choice.driveId,
			itemId: choice.itemId,
		}),
	);
	if (found.status === "failed") {
		if (found.httpStatus === 401) {
			throw dropboxNotConnected();
		}
		if (found.httpStatus === 429 || found.httpStatus >= 500) {
			throw dropboxUnreachable();
		}
		throw unreadable();
	}
	const item = found.item;
	const drivePath = item.drivePath ?? stored?.drivePath ?? null;
	const path = drivePath?.trim();
	if (!item.isFolder || !path || path === "/") {
		throw unreadable();
	}
	return {
		provider: "dropbox",
		driveId: choice.driveId,
		itemId: item.id,
		webUrl: item.webUrl ?? stored?.webUrl ?? null,
		drivePath,
		ancestorIds: [],
		name: item.name,
		siteId: null,
		siteName: null,
		libraryName: null,
	};
}

/**
 * The caller's Dropbox root namespace id, read the first time it is asked
 * for and reused for the rest of the request.
 */
function dropboxRootOnce(
	reader: DocumentFolderConnection,
): () => Promise<string> {
	let root: Promise<string> | undefined;
	return () => {
		root ??= readDropbox("root", () => browseDropboxRoot(reader)).then(
			(found) => found.driveId,
		);
		return root;
	};
}

/**
 * The drive paths of the project's connected transcript folders in the given
 * drives, which only Graph knows, so the overlap refusal can compare them. A
 * transcript folder gone from its drive overlaps nothing; one that cannot be
 * looked up now refuses the connect, to be tried again, rather than skip the
 * check.
 */
async function transcriptFolderPaths(
	caller: GraphCaller,
	projectId: string,
	driveIds: string[],
): Promise<TranscriptFolderDrivePath[]> {
	const transcripts = await db.projectTranscriptFolder.findMany({
		where: { projectId, disconnectedAt: null, driveId: { in: driveIds } },
		select: { driveId: true, itemId: true },
	});
	const paths: TranscriptFolderDrivePath[] = [];
	for (const transcript of transcripts) {
		const found = await readGraph<DriveItemDetailsResult>(
			caller,
			"get_drive_item",
			{ driveId: transcript.driveId, itemId: transcript.itemId },
		);
		if (found.status === "ok") {
			paths.push({
				driveId: transcript.driveId,
				itemId: transcript.itemId,
				drivePath: folderDrivePath(found.item),
			});
		} else if (found.httpStatus !== 404) {
			throw graphUnreachable();
		}
	}
	return paths;
}

/** The transcript folder paths in the drives of folders read from Graph. */
function microsoftTranscriptPaths(
	caller: GraphCaller,
	projectId: string,
	folders: DocumentFolderSelection[],
): Promise<TranscriptFolderDrivePath[]> {
	const driveIds = [...new Set(folders.map((folder) => folder.driveId))];
	return transcriptFolderPaths(caller, projectId, driveIds);
}

interface ConnectRequest {
	project: { id: string; organizationId: string };
	/** Who reads the folders from now on: the caller. */
	readerId: string;
	folders: DocumentFolderSelection[];
	/**
	 * The paths of connected transcript folders in the folders' drives.
	 * Empty for Google Drive and Dropbox: transcript folders are OneDrive only.
	 */
	transcriptPaths: TranscriptFolderDrivePath[];
	context: Parameters<typeof recordAuditFromRequest>[0];
}

/**
 * Connect, or reconnect, folders whose places were read from their drive:
 * refused by name when they overlap another connected folder, then one
 * audit row per folder and a wake for the project's sync. A sync that cannot
 * be started shows on the folders, which are connected all the same.
 */
async function connectAndWake(request: ConnectRequest) {
	const { project, readerId, folders, transcriptPaths, context } = request;

	let connected: Awaited<ReturnType<typeof connectDocumentFolders>>;
	try {
		connected = await connectDocumentFolders({
			projectId: project.id,
			userId: readerId,
			organizationId: project.organizationId,
			folders,
			transcriptFolderPaths: transcriptPaths,
		});
	} catch (error) {
		throw folderConnectRefusal(error);
	}

	for (const result of connected) {
		const folder = folders.find(
			(f) => f.driveId === result.driveId && f.itemId === result.itemId,
		);
		const provider = folder?.provider ?? null;
		recordAuditFromRequest(context, {
			action: result.reconnected
				? "project.document_folder.reconnected"
				: "project.document_folder.connected",
			category: "project",
			organizationId: project.organizationId,
			projectId: project.id,
			resource: folderResource({
				id: result.folderId,
				name: result.name,
			}),
			// Never the description's text.
			metadata: result.reconnected
				? {
						provider,
						previousReaderId: result.previousUserId,
						readerId,
					}
				: {
						provider,
						hasDescription: Boolean(folder?.description?.trim()),
					},
		});
	}

	const importStarted = await wakeDocumentFolderSync(project);
	if (!importStarted) {
		await recordSyncNotStarted(connected);
	}
	return { connected, importStarted };
}

export const connectDocumentFoldersProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/document-folders/connect",
		tags: TAGS,
		summary:
			"Connect OneDrive, SharePoint, Google Drive or Dropbox document folders",
		description:
			"Connects folders to a project, each with an optional description. Their supported files, subfolders included, are imported as project context and kept in step with the drive, read with the caller's own Microsoft (the default), Google Drive or Dropbox connection. A folder that is, holds or lies inside another connected folder is refused.",
	})
	.input(
		projectInput.extend({
			provider: folderSourceInput,
			folders: z
				.array(
					z.object({
						driveId: z.string().min(1),
						itemId: z.string().min(1),
						siteId: z.string().min(1).nullable().optional(),
						siteName: z.string().max(255).nullable().optional(),
						// Left out, a reconnected folder keeps its description.
						description: z
							.string()
							.max(DOCUMENT_FOLDER_DESCRIPTION_MAX)
							.nullable()
							.optional(),
					}),
				)
				.min(1)
				.max(DOCUMENT_FOLDER_MAX_PER_PROJECT),
		}),
	)
	.handler(async ({ input, context }) => {
		const project = await loadEnabledProject(input.projectId);
		assertInputOrgMatchesProject(input.organizationId, project);
		const folders: DocumentFolderSelection[] = [];
		let transcriptPaths: TranscriptFolderDrivePath[] = [];
		if (input.provider === "googledrive") {
			const reader = await googleDriveReader(
				context.user.id,
				project.organizationId,
			);
			for (const choice of input.folders) {
				const place = await googlePlaceOf(reader, choice);
				folders.push(withDescription(place, choice));
			}
		} else if (input.provider === "dropbox") {
			const reader = await dropboxReader(
				context.user.id,
				project.organizationId,
			);
			const rootDriveId = dropboxRootOnce(reader);
			for (const choice of input.folders) {
				const place = await dropboxPlaceOf(reader, rootDriveId, choice);
				folders.push(withDescription(place, choice));
			}
		} else {
			const caller = await graphCaller(
				context.user.id,
				project.organizationId,
			);
			for (const choice of input.folders) {
				const place = await placeOf(caller, choice);
				folders.push(withDescription(place, choice));
			}
			transcriptPaths = await microsoftTranscriptPaths(
				caller,
				project.id,
				folders,
			);
		}

		const { connected, importStarted } = await connectAndWake({
			project,
			readerId: context.user.id,
			folders,
			transcriptPaths,
			context,
		});
		return {
			folders: connected.map((result) => ({
				folderId: result.folderId,
				name: result.name,
				reconnected: result.reconnected,
			})),
			importStarted,
		};
	});

export const reconnectDocumentFolderProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/document-folders/reconnect",
		tags: TAGS,
		summary: "Reconnect a document folder",
		description:
			"Makes the caller the folder's reader: it is read with their own Microsoft, Google Drive or Dropbox connection from then on, and its imported files become theirs. Its description stays. A Google Drive or Dropbox folder the caller cannot open is refused, and its reader stays.",
	})
	.input(projectInput.extend({ folderId: z.string().min(1) }))
	.handler(async ({ input, context }) => {
		const project = await loadEnabledProject(input.projectId);
		assertInputOrgMatchesProject(input.organizationId, project);
		const stored = await db.projectDocumentFolder.findFirst({
			where: {
				id: input.folderId,
				projectId: project.id,
				disconnectedAt: null,
			},
			select: {
				provider: true,
				driveId: true,
				itemId: true,
				siteId: true,
				siteName: true,
				drivePath: true,
				ancestorIds: true,
				webUrl: true,
			},
		});
		if (!stored) {
			throw folderNotFound();
		}

		let folders: DocumentFolderSelection[];
		let transcriptPaths: TranscriptFolderDrivePath[] = [];
		if (stored.provider === "googledrive") {
			const reader = await googleDriveReader(
				context.user.id,
				project.organizationId,
			);
			// Refused here when the caller cannot open the folder, before
			// the reader changes.
			const place = await googlePlaceOf(reader, stored, stored);
			folders = [
				{
					...place,
					// The stored identity: a second editor's My Drive root id
					// is not the folder's drive.
					driveId: stored.driveId,
					itemId: stored.itemId,
				},
			];
		} else if (stored.provider === "dropbox") {
			const reader = await dropboxReader(
				context.user.id,
				project.organizationId,
			);
			// Refused here when the caller's root is not the folder's, or they
			// cannot open it, before the reader changes.
			const place = await dropboxPlaceOf(
				reader,
				dropboxRootOnce(reader),
				stored,
				stored,
			);
			folders = [
				{ ...place, driveId: stored.driveId, itemId: stored.itemId },
			];
		} else {
			const caller = await graphCaller(
				context.user.id,
				project.organizationId,
			);
			const place = await placeOf(caller, stored);
			folders = [
				{
					...place,
					// The row being reconnected, however Graph spells its ids
					// today, so a reconnect never adds a second folder.
					driveId: stored.driveId,
					itemId: stored.itemId,
					// A site name Graph no longer confirms keeps the stored one.
					siteName: place.siteName ?? stored.siteName,
				},
			];
			transcriptPaths = await microsoftTranscriptPaths(
				caller,
				project.id,
				folders,
			);
		}

		const { connected, importStarted } = await connectAndWake({
			project,
			readerId: context.user.id,
			folders,
			transcriptPaths,
			context,
		});
		return {
			folderId: connected[0]?.folderId ?? input.folderId,
			importStarted,
		};
	});
