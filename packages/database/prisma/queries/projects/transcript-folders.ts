/**
 * Database queries for OneDrive transcript folders (Fizzy #3507).
 *
 * A connected folder is read with the Microsoft connection of the person who
 * connected it. Each file found there gets one row, keyed by folder and drive
 * item, so a second read, a reconnect or a retry finds the row and does not
 * import the file again. What a file became is the row's status.
 *
 * NOTE: like `meeting-transcripts.ts`, these are called from procedures that
 * have already authorized the project and from Temporal activities, so tenant
 * filtering is not applied here.
 */

import { TRANSCRIPT_RECORDING_NAME_SUFFIX } from "@repo/utils";
import { db, type Prisma } from "../../client";
import {
	FOLDER_CONNECT_TRANSACTION,
	FolderConnectRefusedError,
	foldersOverlap,
	lockProjectFolderConnects,
	sameItem,
} from "./document-folders";

export const TRANSCRIPT_FOLDER_FILE_STATUS = {
	PENDING: "PENDING",
	IMPORTING: "IMPORTING",
	IMPORTED: "IMPORTED",
	DUPLICATE: "DUPLICATE",
	SKIPPED: "SKIPPED",
	FAILED: "FAILED",
} as const;

export type TranscriptFolderFileStatus =
	(typeof TRANSCRIPT_FOLDER_FILE_STATUS)[keyof typeof TRANSCRIPT_FOLDER_FILE_STATUS];

/** How many skipped or failed files a folder lists by name. */
const PROBLEM_FILES_SHOWN = 5;

/** The largest size the INTEGER column holds. */
const MAX_STORED_SIZE = 2_147_483_647;

/**
 * A meeting recording's file row (Fizzy #3634). Recordings are transcribed by
 * their own workflow, so the folder sync's batches leave them out.
 *
 * Built when a query runs, not when this module loads: many tests replace
 * `@repo/utils` with a partial mock and still load this module.
 */
function recordingName(): Prisma.StringFilter {
	return { endsWith: TRANSCRIPT_RECORDING_NAME_SUFFIX, mode: "insensitive" };
}

const WAITING_STATUSES = [
	TRANSCRIPT_FOLDER_FILE_STATUS.PENDING,
	TRANSCRIPT_FOLDER_FILE_STATUS.IMPORTING,
];

export interface TranscriptFolderSelection {
	driveId: string;
	itemId: string;
	name: string;
	webUrl?: string | null;
	/**
	 * The folder's path in its drive, from Graph. With it, a folder that holds
	 * or lies in a connected document folder is refused too.
	 */
	drivePath?: string | null;
}

/**
 * Files that could not be copied from OneDrive or SharePoint, the ones a reconnect offers
 * again. A file that was copied has a context, which says why it failed.
 */
function uncopiedFilesOf(folderIds: string[]) {
	return {
		folderId: { in: folderIds },
		status: TRANSCRIPT_FOLDER_FILE_STATUS.FAILED,
		contextId: null,
	};
}

/**
 * Connect folders to a project, or reconnect them.
 *
 * A folder connected before keeps its file rows, so reconnecting does not
 * import what was already imported. It is read again as the person
 * reconnecting it, from scratch, which is what repairs a folder whose
 * connection had stopped working. A file that could not be copied is offered
 * again, which is the retry the card asks for; one that was copied and could
 * not be read is not, since its context already says why.
 */
export async function connectTranscriptFolders(params: {
	projectId: string;
	userId: string;
	organizationId?: string;
	folders: TranscriptFolderSelection[];
}) {
	const connected = await db.$transaction(async (tx) => {
		// Under the lock document-folder connects take, so a document folder
		// cannot be connected over this one at the same moment.
		await lockProjectFolderConnects(tx, params.projectId);
		const documentFolders = await tx.projectDocumentFolder.findMany({
			where: { projectId: params.projectId, disconnectedAt: null },
			select: {
				driveId: true,
				itemId: true,
				name: true,
				drivePath: true,
			},
		});
		for (const folder of params.folders) {
			for (const documentFolder of documentFolders) {
				if (sameItem(documentFolder, folder)) {
					throw new FolderConnectRefusedError(
						"SAME_AS_DOCUMENT_FOLDER",
						folder.name,
						documentFolder.name,
					);
				}
				if (
					foldersOverlap(
						{
							driveId: folder.driveId,
							drivePath: folder.drivePath ?? null,
						},
						documentFolder,
					)
				) {
					throw new FolderConnectRefusedError(
						"OVERLAPS_DOCUMENT_FOLDER",
						folder.name,
						documentFolder.name,
					);
				}
			}
		}
		const saved = [];
		for (const folder of params.folders) {
			saved.push(
				await tx.projectTranscriptFolder.upsert({
					where: {
						projectId_driveId_itemId: {
							projectId: params.projectId,
							driveId: folder.driveId,
							itemId: folder.itemId,
						},
					},
					create: {
						projectId: params.projectId,
						driveId: folder.driveId,
						itemId: folder.itemId,
						name: folder.name,
						webUrl: folder.webUrl ?? null,
						userId: params.userId,
						organizationId: params.organizationId,
						// A folder connected from now on transcribes its
						// recordings, and the connect dialog says so. A
						// reconnect leaves the switch where it is.
						transcribeRecordings: true,
					},
					update: {
						name: folder.name,
						webUrl: folder.webUrl ?? null,
						userId: params.userId,
						disconnectedAt: null,
						lastSyncError: null,
						discoveredAt: null,
					},
					select: { id: true },
				}),
			);
		}
		return saved;
	}, FOLDER_CONNECT_TRANSACTION);
	await db.projectTranscriptFolderFile.updateMany({
		where: uncopiedFilesOf(connected.map((folder) => folder.id)),
		data: {
			status: TRANSCRIPT_FOLDER_FILE_STATUS.PENDING,
			reason: null,
		},
	});
	return connected;
}

/**
 * Stop reading a folder. What it supplied stays, as the card asks: the
 * transcripts and their file rows are left alone.
 */
export async function disconnectTranscriptFolder(params: {
	projectId: string;
	folderId: string;
}): Promise<boolean> {
	const result = await db.projectTranscriptFolder.updateMany({
		where: {
			id: params.folderId,
			projectId: params.projectId,
			disconnectedAt: null,
		},
		data: { disconnectedAt: new Date() },
	});
	return result.count > 0;
}

/** A project's connected folders with where their files stand. */
export async function listTranscriptFolders(projectId: string) {
	const folders = await db.projectTranscriptFolder.findMany({
		where: { projectId, disconnectedAt: null },
		orderBy: { connectedAt: "asc" },
		select: {
			id: true,
			driveId: true,
			itemId: true,
			name: true,
			webUrl: true,
			connectedAt: true,
			lastSyncAt: true,
			lastSyncError: true,
			discoveredAt: true,
			transcribeRecordings: true,
			userId: true,
			user: { select: { name: true } },
		},
	});
	if (folders.length === 0) {
		return [];
	}

	const folderIds = folders.map((folder) => folder.id);
	const [counts, uncopied, problems, recordings] = await Promise.all([
		db.projectTranscriptFolderFile.groupBy({
			by: ["folderId", "status"],
			where: { folderId: { in: folderIds } },
			_count: { _all: true },
		}),
		db.projectTranscriptFolderFile.groupBy({
			by: ["folderId"],
			where: uncopiedFilesOf(folderIds),
			_count: { _all: true },
		}),
		db.projectTranscriptFolderFile.findMany({
			where: {
				folderId: { in: folderIds },
				status: {
					in: [
						TRANSCRIPT_FOLDER_FILE_STATUS.SKIPPED,
						TRANSCRIPT_FOLDER_FILE_STATUS.FAILED,
						TRANSCRIPT_FOLDER_FILE_STATUS.DUPLICATE,
					],
				},
			},
			orderBy: { updatedAt: "desc" },
			select: {
				folderId: true,
				name: true,
				status: true,
				reason: true,
			},
		}),
		db.projectTranscriptFolderFile.groupBy({
			by: ["folderId"],
			where: { folderId: { in: folderIds }, name: recordingName() },
			_count: { _all: true },
		}),
	]);

	return folders.map((folder) => {
		const byStatus = (status: TranscriptFolderFileStatus) =>
			counts.find(
				(row) => row.folderId === folder.id && row.status === status,
			)?._count._all ?? 0;
		const imported = byStatus(TRANSCRIPT_FOLDER_FILE_STATUS.IMPORTED);
		const duplicate = byStatus(TRANSCRIPT_FOLDER_FILE_STATUS.DUPLICATE);
		const skipped = byStatus(TRANSCRIPT_FOLDER_FILE_STATUS.SKIPPED);
		const failed = byStatus(TRANSCRIPT_FOLDER_FILE_STATUS.FAILED);
		const inProgress =
			byStatus(TRANSCRIPT_FOLDER_FILE_STATUS.PENDING) +
			byStatus(TRANSCRIPT_FOLDER_FILE_STATUS.IMPORTING);
		return {
			id: folder.id,
			// What a reconnect sends back.
			driveId: folder.driveId,
			itemId: folder.itemId,
			name: folder.name,
			webUrl: folder.webUrl,
			connectedAt: folder.connectedAt,
			connectedByName: folder.user.name,
			lastSyncAt: folder.lastSyncAt,
			lastSyncError: folder.lastSyncError,
			/** False while the folder has not been listed in full yet. */
			discoveryComplete: folder.discoveredAt !== null,
			/** Whether the folder's MP4 recordings are transcribed. */
			transcribeRecordings: folder.transcribeRecordings,
			counts: {
				discovered:
					imported + duplicate + skipped + failed + inProgress,
				imported,
				// A file the project already had is not imported twice, and says so.
				skipped: skipped + duplicate,
				failed,
				/** The failed files a reconnect tries again. */
				uncopied:
					uncopied.find((row) => row.folderId === folder.id)?._count
						._all ?? 0,
				inProgress,
				/** MP4 recordings found in the folder, whatever became of them. */
				recordings:
					recordings.find((row) => row.folderId === folder.id)?._count
						._all ?? 0,
			},
			problems: problems
				.filter((file) => file.folderId === folder.id)
				.slice(0, PROBLEM_FILES_SHOWN)
				.map((file) => ({
					name: file.name,
					status: file.status,
					reason: file.reason,
				})),
		};
	});
}

/** The folders a sync should read now. */
export async function listActiveTranscriptFolderIds(
	projectId: string,
): Promise<string[]> {
	const folders = await db.projectTranscriptFolder.findMany({
		where: { projectId, disconnectedAt: null },
		orderBy: { connectedAt: "asc" },
		select: { id: true },
	});
	return folders.map((folder) => folder.id);
}

export async function getTranscriptFolder(folderId: string) {
	return await db.projectTranscriptFolder.findUnique({
		where: { id: folderId },
		select: {
			id: true,
			projectId: true,
			driveId: true,
			itemId: true,
			name: true,
			disconnectedAt: true,
			transcribeRecordings: true,
			userId: true,
			organizationId: true,
		},
	});
}

/** The outcome of reading a folder, for its admins to see. */
export async function recordTranscriptFolderRead(params: {
	folderId: string;
	error?: string;
	/** The read listed the whole folder, not just its first pages. */
	complete?: boolean;
}) {
	const now = new Date();
	await db.projectTranscriptFolder.update({
		where: { id: params.folderId },
		data: params.error
			? { lastSyncError: params.error }
			: {
					lastSyncAt: now,
					lastSyncError: null,
					...(params.complete ? { discoveredAt: now } : {}),
				},
	});
}

/**
 * Record the files a read found. A file already recorded is left as it is,
 * whatever it became, which is what makes a read safe to repeat.
 */
export async function recordDiscoveredFolderFiles(params: {
	folderId: string;
	projectId: string;
	userId: string;
	organizationId?: string | null;
	files: Array<{
		driveItemId: string;
		name: string;
		size: number | null;
		status:
			| typeof TRANSCRIPT_FOLDER_FILE_STATUS.PENDING
			| typeof TRANSCRIPT_FOLDER_FILE_STATUS.SKIPPED;
		reason?: string;
	}>;
	/**
	 * Items of the folder that are not files, such as shortcuts to another
	 * drive, whose rows an earlier read recorded as skipped files.
	 */
	forgetSkipped?: string[];
	/**
	 * Skipped files to offer again, such as recordings skipped before they
	 * could be transcribed (Fizzy #3634). Only rows whose reason starts with
	 * one of `reasonsStartingWith`, since a reason's wording can change
	 * between releases, and never one that has a context.
	 */
	reopenSkipped?: { driveItemIds: string[]; reasonsStartingWith: string[] };
}) {
	if (params.forgetSkipped?.length) {
		await db.projectTranscriptFolderFile.deleteMany({
			where: {
				folderId: params.folderId,
				driveItemId: { in: params.forgetSkipped },
				status: TRANSCRIPT_FOLDER_FILE_STATUS.SKIPPED,
				contextId: null,
			},
		});
	}
	if (params.reopenSkipped?.driveItemIds.length) {
		await db.projectTranscriptFolderFile.updateMany({
			where: {
				folderId: params.folderId,
				driveItemId: { in: params.reopenSkipped.driveItemIds },
				status: TRANSCRIPT_FOLDER_FILE_STATUS.SKIPPED,
				contextId: null,
				OR: params.reopenSkipped.reasonsStartingWith.map((start) => ({
					reason: { startsWith: start },
				})),
			},
			data: {
				status: TRANSCRIPT_FOLDER_FILE_STATUS.PENDING,
				reason: null,
			},
		});
	}
	if (params.files.length === 0) {
		return;
	}
	await db.projectTranscriptFolderFile.createMany({
		data: params.files.map((file) => ({
			folderId: params.folderId,
			projectId: params.projectId,
			driveItemId: file.driveItemId,
			name: file.name,
			// A recording can be larger than the column holds. The size is only
			// shown, and such a file is skipped anyway, so it is left out rather
			// than failing the whole folder's write.
			size:
				file.size !== null && file.size <= MAX_STORED_SIZE
					? file.size
					: null,
			status: file.status,
			reason: file.reason ?? null,
			userId: params.userId,
			organizationId: params.organizationId ?? null,
		})),
		skipDuplicates: true,
	});
}

/**
 * Files of a still-connected folder that are waiting to be imported. Not its
 * recordings: those wait for the recordings workflow instead.
 */
export async function listPendingFolderFileIds(
	folderId: string,
	limit: number,
): Promise<string[]> {
	const files = await db.projectTranscriptFolderFile.findMany({
		where: {
			folderId,
			status: { in: WAITING_STATUSES },
			NOT: { name: recordingName() },
			folder: { disconnectedAt: null },
		},
		orderBy: { createdAt: "asc" },
		take: limit,
		select: { id: true },
	});
	return files.map((file) => file.id);
}

/** How many of a folder's recordings are waiting to be transcribed. */
export async function countWaitingRecordings(
	folderId: string,
): Promise<number> {
	return await db.projectTranscriptFolderFile.count({
		where: {
			folderId,
			status: { in: WAITING_STATUSES },
			name: recordingName(),
		},
	});
}

/**
 * A project's recordings waiting to be transcribed, oldest first. A folder
 * whose last read failed is left out until a read succeeds again, so a folder
 * waiting on a reconnect does not hold up the project's other folders.
 */
export async function listWaitingRecordingFileIds(
	projectId: string,
	limit: number,
): Promise<string[]> {
	const files = await db.projectTranscriptFolderFile.findMany({
		where: {
			projectId,
			status: { in: WAITING_STATUSES },
			name: recordingName(),
			folder: { disconnectedAt: null, lastSyncError: null },
		},
		orderBy: { createdAt: "asc" },
		take: limit,
		select: { id: true },
	});
	return files.map((file) => file.id);
}

/**
 * Turn transcription of a connected folder's recordings on or off. False when
 * the project has no such connected folder.
 */
export async function setTranscriptFolderTranscribeRecordings(params: {
	projectId: string;
	folderId: string;
	enabled: boolean;
}): Promise<boolean> {
	const result = await db.projectTranscriptFolder.updateMany({
		where: {
			id: params.folderId,
			projectId: params.projectId,
			disconnectedAt: null,
		},
		data: { transcribeRecordings: params.enabled },
	});
	return result.count > 0;
}

export async function getTranscriptFolderFile(fileId: string) {
	return await db.projectTranscriptFolderFile.findUnique({
		where: { id: fileId },
		select: {
			id: true,
			projectId: true,
			driveItemId: true,
			name: true,
			size: true,
			status: true,
			contextId: true,
			folder: {
				select: {
					id: true,
					name: true,
					driveId: true,
					disconnectedAt: true,
					transcribeRecordings: true,
					userId: true,
					organizationId: true,
				},
			},
		},
	});
}

/**
 * Create the context a file is imported into and record it on the file, in one
 * transaction. Apart, a crash between the two left a context nothing pointed
 * at, and the retry made a second one. The file is claimed only while it has
 * no context, so of two attempts only one creates it; the other gets the
 * context the first made.
 */
export async function createFolderFileContext(params: {
	fileId: string;
	projectId: string;
	s3Path: string;
	s3Bucket: string;
	originalFilename: string;
	mimeType: string;
	fileSize: number;
	metadata: Prisma.InputJsonValue;
	userId: string;
	organizationId?: string;
}): Promise<{ contextId: string }> {
	try {
		return await db.$transaction(async (tx) => {
			const context = await tx.projectContext.create({
				data: {
					projectId: params.projectId,
					type: "MEETING_TRANSCRIPT",
					content: "",
					s3Path: params.s3Path,
					s3Bucket: params.s3Bucket,
					originalFilename: params.originalFilename,
					mimeType: params.mimeType,
					fileSize: params.fileSize,
					extractionStatus: "PENDING",
					metadata: params.metadata,
					userId: params.userId,
					organizationId: params.organizationId,
				},
				select: { id: true },
			});
			await tx.projectTranscriptFolderFile.update({
				where: { id: params.fileId, contextId: null },
				data: {
					contextId: context.id,
					status: TRANSCRIPT_FOLDER_FILE_STATUS.IMPORTING,
				},
			});
			return { contextId: context.id };
		});
	} catch (error) {
		// Another attempt attached its context first; this one rolled back.
		if ((error as { code?: string } | null)?.code === "P2025") {
			const file = await db.projectTranscriptFolderFile.findUnique({
				where: { id: params.fileId },
				select: { contextId: true },
			});
			if (file?.contextId) {
				return { contextId: file.contextId };
			}
		}
		throw error;
	}
}

export async function setFolderFileOutcome(params: {
	fileId: string;
	status: Exclude<
		TranscriptFolderFileStatus,
		| typeof TRANSCRIPT_FOLDER_FILE_STATUS.PENDING
		| typeof TRANSCRIPT_FOLDER_FILE_STATUS.IMPORTING
	>;
	reason?: string | null;
	/** The context made for the file was removed again. */
	clearContext?: boolean;
}) {
	await db.projectTranscriptFolderFile.update({
		where: { id: params.fileId },
		data: {
			status: params.status,
			reason: params.reason ?? null,
			...(params.clearContext ? { contextId: null } : {}),
		},
	});
}
