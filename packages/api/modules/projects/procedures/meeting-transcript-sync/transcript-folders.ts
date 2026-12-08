import { ORPCError } from "@orpc/server";
import {
	connectTranscriptFolders,
	db,
	disconnectTranscriptFolder,
	listTranscriptFolders,
	recordTranscriptFolderRead,
	resolveOwnWorkflowIntegrationForProvider,
	setTranscriptFolderTranscribeRecordings,
} from "@repo/database";
import {
	type DriveFolderItem,
	type DriveItemDetailsResult,
	driveItemPath,
	executeMicrosoftTeamsTool,
	isMicrosoftNotConnectedError,
	type SharePointDriveList,
	type SharePointSiteList,
} from "@repo/integrations/microsoft";
import { logger } from "@repo/logs";
import { getTemporalClient } from "@repo/temporal";
import {
	isTranscriptRecording,
	TRANSCRIPT_UPLOAD_MAX_BYTES,
	transcriptUploadFormatOf,
} from "@repo/utils";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import { assertInputOrgMatchesProject } from "../../../../lib/authorized-project-tenant";
import { withCorrelationMemo } from "../../../../lib/temporal-correlation";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { folderConnectRefusal } from "../../lib/folder-connect-refusal";

/**
 * OneDrive and SharePoint transcript folders (Fizzy #3507).
 *
 * Connecting, listing and disconnecting take the same permission as linking a
 * Teams meeting, PROJECT_UPDATE, since a folder is one more meeting source.
 * The folder is read with the Microsoft connection of whoever connects it, so
 * browsing reads the caller's own OneDrive and the SharePoint sites they can
 * open, inside the permissions the Microsoft connection already has.
 */

const MICROSOFT_NOT_CONNECTED =
	"Connect your Microsoft account in Settings → Integrations to choose OneDrive or SharePoint folders.";

/** A folder's path could not be looked up now; Graph's text stays out. */
function pathLookupFailed() {
	return new ORPCError("BAD_GATEWAY", {
		message: "Microsoft could not be reached. Try again in a moment.",
	});
}

/**
 * The project, from its own row: the tenant never comes from the input. Each
 * handler checks the input's organization against it itself.
 */
async function loadProject(projectId: string) {
	const project = await db.project.findUnique({
		where: { id: projectId },
		select: { id: true, organizationId: true },
	});
	if (!project) {
		throw new ORPCError("NOT_FOUND", { message: "Project not found" });
	}
	return project;
}

const SYNC_NOT_STARTED =
	"Importing could not be started. Reconnect the folder to try again.";

/**
 * The caller's own Microsoft connection. Not a connection someone shared with
 * the organization: "My OneDrive" has to be the viewer's, and a folder chosen
 * here is read as them from then on.
 */
async function ownMicrosoftConnectionId(
	userId: string,
	organizationId: string | undefined,
): Promise<string> {
	const own = await resolveOwnWorkflowIntegrationForProvider(
		"MICROSOFT_GRAPH",
		userId,
		organizationId,
	);
	if (!own) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: MICROSOFT_NOT_CONNECTED,
			data: { code: "MICROSOFT_NOT_CONNECTED" },
		});
	}
	return own.id;
}

/** Wake the project's folder sync, starting it if it is not running. */
async function wakeFolderSync(projectId: string): Promise<void> {
	const client = await getTemporalClient();
	await client.workflow.signalWithStart(
		"transcriptFolderSyncWorkflow",
		withCorrelationMemo({
			taskQueue: "project-documents",
			workflowId: `transcript-folder-sync-${projectId}`,
			args: [{ projectId }],
			signal: "syncTranscriptFoldersNow",
			signalArgs: [],
		}),
	);
}

const projectInput = z.object({
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
});

/** Graph's name for a drive's top folder, where a library is opened. */
const DRIVE_ROOT = "root";

/** A level of SharePoint above its folders. */
const sharePointInput = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("sites"),
		/** Left out for the sites the caller follows. */
		search: z.string().trim().min(1).max(200).optional(),
	}),
	z.object({ kind: z.literal("libraries"), siteId: z.string().min(1) }),
]);

/** Unavailable for an account without SharePoint, such as a personal one. */
type SharePointLevel =
	| {
			status: "available";
			sites: Array<{
				siteId: string;
				name: string;
				webUrl: string | null;
			}>;
			libraries: Array<{
				driveId: string;
				name: string;
				webUrl: string | null;
			}>;
	  }
	| { status: "unavailable" };

interface BrowsedFolder {
	driveId: string;
	itemId: string;
	name: string;
	childCount: number;
	webUrl: string | null;
	/** A folder someone shared that was added to this OneDrive. */
	shared?: true;
}

/** One level of the picker. Only a SharePoint level above folders has `sharePoint`. */
interface BrowsedLevel {
	folders: BrowsedFolder[];
	transcriptFileCount: number;
	/** MP4 meeting recordings at this level, transcribed once connected. */
	recordingFileCount: number;
	truncated: boolean;
	sharePoint?: SharePointLevel;
}

/** One Graph read as the caller. */
type ReadGraph = <T>(
	method: string,
	args: Record<string, unknown>,
) => Promise<T>;

async function browseSharePoint(
	read: ReadGraph,
	place: z.infer<typeof sharePointInput>,
): Promise<SharePointLevel> {
	if (place.kind === "libraries") {
		const found = await read<SharePointDriveList>(
			"list_sharepoint_site_drives",
			{ siteId: place.siteId },
		);
		return found.status === "unavailable"
			? found
			: {
					status: "available",
					sites: [],
					libraries: found.drives
						.filter((drive) => drive.provider === "sharepoint")
						.map((drive) => ({
							driveId: drive.id,
							name: drive.name,
							webUrl: drive.webUrl,
						})),
				};
	}
	const found = place.search
		? await read<SharePointSiteList>("search_sharepoint_sites", {
				query: place.search,
			})
		: await read<SharePointSiteList>("list_followed_sharepoint_sites", {});
	return found.status === "unavailable"
		? found
		: {
				status: "available",
				sites: found.sites.map((site) => ({
					siteId: site.id,
					name: site.name,
					webUrl: site.webUrl,
				})),
				libraries: [],
			};
}

/**
 * A library chosen whole, by its top folder's own id. Stored as "root" it
 * would be a second folder to the project when reached by that id.
 */
async function withRootItemId<
	T extends { driveId: string; itemId: string; name: string },
>(
	folder: T,
	lookUp: (folder: T) => Promise<DriveItemDetailsResult>,
): Promise<T> {
	if (folder.itemId !== DRIVE_ROOT) {
		return folder;
	}
	const found = await lookUp(folder);
	if (found.status === "ok") {
		return { ...folder, itemId: found.item.id };
	}
	if (found.httpStatus === 429 || found.httpStatus >= 500) {
		throw pathLookupFailed();
	}
	throw new ORPCError("BAD_REQUEST", {
		message: `${folder.name} could not be read. It may have been deleted, or your Microsoft account cannot open it.`,
	});
}

export const browseTranscriptFoldersProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/meeting-transcript-sync/folders/browse",
		tags: ["Projects", "Meeting Transcript Sync"],
		summary: "Browse OneDrive and SharePoint folders",
		description:
			"Lists the folders inside a OneDrive or SharePoint folder, or the caller's OneDrive root, with how many supported transcript files each level holds. A folder someone shared that was added to the OneDrive is listed by the ids of the folder it points to, marked shared. With sharePoint, lists the sites the caller follows or a site search instead, or a site's document libraries; a library is then opened with its driveId and the itemId \"root\".",
	})
	.input(
		projectInput.extend({
			driveId: z.string().min(1).optional(),
			itemId: z.string().min(1).optional(),
			sharePoint: sharePointInput.optional(),
		}),
	)
	.handler(async ({ input, context }): Promise<BrowsedLevel> => {
		const project = await loadProject(input.projectId);
		assertInputOrgMatchesProject(input.organizationId, project);
		const organizationId = project.organizationId ?? undefined;
		const connectionId = await ownMicrosoftConnectionId(
			context.user.id,
			organizationId,
		);

		// An opened folder can be in either place, and its ids do not say which.
		const what = input.sharePoint
			? "SharePoint"
			: input.driveId
				? "This folder"
				: "OneDrive";
		const read: ReadGraph = async <T>(
			method: string,
			args: Record<string, unknown>,
		) => {
			try {
				return (await executeMicrosoftTeamsTool(
					method,
					args,
					context.user.id,
					organizationId,
					connectionId,
				)) as T;
			} catch (error) {
				const message =
					error instanceof Error ? error.message : String(error);
				if (isMicrosoftNotConnectedError(message)) {
					throw new ORPCError("PRECONDITION_FAILED", {
						message: MICROSOFT_NOT_CONNECTED,
						data: { code: "MICROSOFT_NOT_CONNECTED" },
					});
				}
				logger.warn(
					"[TranscriptFolders] Microsoft could not be browsed",
					{ projectId: input.projectId, method, error: message },
				);
				throw new ORPCError("BAD_GATEWAY", {
					message: `${what} could not be read. Try again in a moment.`,
				});
			}
		};

		if (input.sharePoint) {
			return {
				folders: [],
				transcriptFileCount: 0,
				recordingFileCount: 0,
				truncated: false,
				sharePoint: await browseSharePoint(read, input.sharePoint),
			};
		}

		const listing = await read<{
			items: DriveFolderItem[];
			truncated: boolean;
		}>("list_drive_children", {
			driveId: input.driveId,
			itemId: input.itemId,
			maxItems: 1000,
		});

		const files = listing.items.filter(
			(item) => !item.isFolder && !item.isShortcut && !item.shortcutTo,
		);
		return {
			folders: listing.items.flatMap((item): BrowsedFolder[] => {
				// A folder someone shared, added to this OneDrive: listed as
				// the folder it points to, which is what is read and connected.
				// Checked first, should Graph also mark the shortcut a folder.
				// The connect still checks that the caller can read it.
				const target = item.shortcutTo;
				if (item.isShortcut || target) {
					// One whose target Graph did not name is left out.
					return target?.isFolder
						? [
								{
									driveId: target.driveId,
									itemId: target.itemId,
									name: item.name,
									childCount: target.childCount ?? 0,
									webUrl: target.webUrl ?? item.webUrl,
									shared: true,
								},
							]
						: [];
				}
				if (item.isFolder) {
					return [
						{
							driveId: item.driveId,
							itemId: item.id,
							name: item.name,
							childCount: item.childCount ?? 0,
							webUrl: item.webUrl,
						},
					];
				}
				return [];
			}),
			// What this level would import, for the empty-folder state.
			transcriptFileCount: files.filter(
				(item) =>
					transcriptUploadFormatOf(item.name) !== null &&
					(item.size ?? 0) <= TRANSCRIPT_UPLOAD_MAX_BYTES,
			).length,
			recordingFileCount: files.filter((item) =>
				isTranscriptRecording(item.name),
			).length,
			truncated: listing.truncated,
		};
	});

export const connectTranscriptFoldersProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/meeting-transcript-sync/folders/connect",
		tags: ["Projects", "Meeting Transcript Sync"],
		summary: "Connect OneDrive or SharePoint transcript folders",
		description:
			"Connects OneDrive or SharePoint folders to a project. Existing and future supported transcript files directly in each folder are imported, read with the caller's Microsoft connection. MP4 recordings in a newly connected folder are transcribed with the organization's AI provider.",
	})
	.input(
		projectInput.extend({
			folders: z
				.array(
					z.object({
						driveId: z.string().min(1),
						itemId: z.string().min(1),
						name: z.string().min(1).max(255),
						webUrl: z.string().url().nullable().optional(),
					}),
				)
				.min(1)
				.max(20),
		}),
	)
	.handler(async ({ input, context }) => {
		const project = await loadProject(input.projectId);
		assertInputOrgMatchesProject(input.organizationId, project);
		const organizationId = project.organizationId ?? undefined;
		const connectionId = await ownMicrosoftConnectionId(
			context.user.id,
			organizationId,
		);

		// Each folder must be one the caller can read now: the sync will read
		// it as them, and an id typed in by hand is not a folder they chose.
		for (const folder of input.folders) {
			try {
				await executeMicrosoftTeamsTool(
					"list_drive_children",
					{
						driveId: folder.driveId,
						itemId: folder.itemId,
						maxItems: 1,
					},
					context.user.id,
					organizationId,
					connectionId,
				);
			} catch (error) {
				const message =
					error instanceof Error ? error.message : String(error);
				throw new ORPCError(
					isMicrosoftNotConnectedError(message)
						? "PRECONDITION_FAILED"
						: "BAD_REQUEST",
					{
						message: isMicrosoftNotConnectedError(message)
							? MICROSOFT_NOT_CONNECTED
							: `${folder.name} could not be read: ${message}`,
					},
				);
			}
		}

		const chosen = await Promise.all(
			input.folders.map((folder) =>
				withRootItemId(
					folder,
					async ({ driveId, itemId }) =>
						(await executeMicrosoftTeamsTool(
							"get_drive_item",
							{ driveId, itemId },
							context.user.id,
							organizationId,
							connectionId,
						).catch((error: unknown) => {
							logger.warn(
								"[TranscriptFolders] Library root lookup failed",
								{
									projectId: input.projectId,
									errorName:
										error instanceof Error
											? error.name
											: typeof error,
								},
							);
							throw pathLookupFailed();
						})) as DriveItemDetailsResult,
				),
			),
		);

		// Beside connected document folders, each folder's drive path lets the
		// connect refuse one that holds or lies inside one of them. A lookup
		// that finds nothing connects without a path, so only the same folder
		// is refused; one that fails otherwise refuses the connect, to be
		// tried again, rather than skip the overlap check.
		const documentFolders = await db.projectDocumentFolder.count({
			where: { projectId: input.projectId, disconnectedAt: null },
		});
		const folders =
			documentFolders === 0
				? chosen
				: await Promise.all(
						chosen.map(async (folder) => {
							const found = (await executeMicrosoftTeamsTool(
								"get_drive_item",
								{
									driveId: folder.driveId,
									itemId: folder.itemId,
								},
								context.user.id,
								organizationId,
								connectionId,
							).catch((error: unknown) => {
								logger.warn(
									"[TranscriptFolders] Folder path lookup failed",
									{
										projectId: input.projectId,
										errorName:
											error instanceof Error
												? error.name
												: typeof error,
									},
								);
								throw pathLookupFailed();
							})) as DriveItemDetailsResult;
							if (found.status === "ok") {
								// A path Graph left out is unknown, not the drive's
								// root: as the root, the folder would "hold" every
								// document folder in its drive. Only the same folder
								// is then refused.
								const drivePath = found.item.isRoot
									? "/"
									: driveItemPath(found.item);
								return drivePath
									? { ...folder, drivePath }
									: folder;
							}
							if (found.httpStatus === 404) {
								return folder;
							}
							throw pathLookupFailed();
						}),
					);

		let connected: Awaited<ReturnType<typeof connectTranscriptFolders>>;
		try {
			connected = await connectTranscriptFolders({
				projectId: input.projectId,
				userId: context.user.id,
				organizationId,
				folders,
			});
		} catch (error) {
			throw folderConnectRefusal(error);
		}

		try {
			await wakeFolderSync(input.projectId);
		} catch (error) {
			// Nothing else would start it: the interval lives in the workflow
			// that failed to start. The folders say so, and Reconnect retries.
			logger.error(
				"[TranscriptFolders] Folder sync could not be started",
				{
					projectId: input.projectId,
					error:
						error instanceof Error ? error.message : String(error),
				},
			);
			await Promise.all(
				connected.map((folder) =>
					recordTranscriptFolderRead({
						folderId: folder.id,
						error: SYNC_NOT_STARTED,
					}),
				),
			);
			return { connected: connected.length, importStarted: false };
		}

		return { connected: connected.length, importStarted: true };
	});

export const listTranscriptFoldersProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "POST",
		path: "/projects/{projectId}/meeting-transcript-sync/folders",
		tags: ["Projects", "Meeting Transcript Sync"],
		summary: "List connected OneDrive transcript folders",
		description:
			"Lists a project's connected OneDrive transcript folders with their import progress, and why files were skipped or failed.",
	})
	.input(projectInput)
	.handler(async ({ input }) => {
		const project = await loadProject(input.projectId);
		assertInputOrgMatchesProject(input.organizationId, project);
		return { folders: await listTranscriptFolders(input.projectId) };
	});

export const disconnectTranscriptFolderProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/meeting-transcript-sync/folders/disconnect",
		tags: ["Projects", "Meeting Transcript Sync"],
		summary: "Disconnect a OneDrive transcript folder",
		description:
			"Stops importing from a folder. Transcripts already imported from it stay.",
	})
	.input(projectInput.extend({ folderId: z.string().min(1) }))
	.handler(async ({ input }) => {
		const project = await loadProject(input.projectId);
		assertInputOrgMatchesProject(input.organizationId, project);
		const disconnected = await disconnectTranscriptFolder({
			projectId: input.projectId,
			folderId: input.folderId,
		});
		if (!disconnected) {
			throw new ORPCError("NOT_FOUND", {
				message: "Folder not found",
			});
		}
		return { disconnected: true };
	});

export const setTranscriptFolderRecordingsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/meeting-transcript-sync/folders/recordings",
		tags: ["Projects", "Meeting Transcript Sync"],
		summary: "Turn transcription of a folder's MP4 recordings on or off",
		description:
			"Turning it on transcribes the MP4 recordings already in the folder and those added later, with the organization's own OpenAI or Groq key. Turning it off skips recordings not yet started; transcripts already made stay.",
	})
	.input(
		projectInput.extend({
			folderId: z.string().min(1),
			enabled: z.boolean(),
		}),
	)
	.handler(async ({ input, context }) => {
		const project = await loadProject(input.projectId);
		assertInputOrgMatchesProject(input.organizationId, project);
		const updated = await setTranscriptFolderTranscribeRecordings({
			projectId: input.projectId,
			folderId: input.folderId,
			enabled: input.enabled,
		});
		if (!updated) {
			throw new ORPCError("NOT_FOUND", {
				message: "Folder not found",
			});
		}
		// On sends the folder's recordings to the organization's AI provider;
		// the record says who allowed that, for which folder.
		recordAuditFromRequest(context, {
			action: "project.transcript_folder.recordings_changed",
			category: "project",
			organizationId: project.organizationId,
			projectId: input.projectId,
			resource: { type: "project_transcript_folder", id: input.folderId },
			metadata: { transcribeRecordings: input.enabled },
		});
		if (!input.enabled) {
			return { transcribeRecordings: false, importStarted: false };
		}

		// The next read offers the folder's skipped recordings again and wakes
		// their transcription; reading now means not waiting for the interval.
		try {
			await wakeFolderSync(input.projectId);
		} catch (error) {
			// The switch stands; the folder's next scheduled read picks it up.
			logger.warn(
				"[TranscriptFolders] Folder sync could not be woken for recordings",
				{
					projectId: input.projectId,
					error:
						error instanceof Error ? error.message : String(error),
				},
			);
			return { transcribeRecordings: true, importStarted: false };
		}
		return { transcribeRecordings: true, importStarted: true };
	});
