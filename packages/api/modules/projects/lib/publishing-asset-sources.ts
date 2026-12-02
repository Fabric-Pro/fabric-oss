import { createHash } from "node:crypto";
import { addAbortSignal } from "node:stream";
import { config } from "@repo/config";
import {
	db,
	Prisma,
	resolveMeetingDisplayName,
	type TopicProvenance,
} from "@repo/database";
import { Permissions } from "@repo/permissions";
import { getObjectStream, getStorageProvider } from "@repo/storage";
import { buildContentDisposition } from "@repo/utils/attachment";
import { z } from "zod";
import { resolveProjectPermissionDecision } from "../../../lib/project-permission-decision";
import { canReadParlumeTranscript } from "./parlume-transcript-access";

const MAX_SOURCES = 30;
const MAX_TRANSCRIPT_PREVIEW_CHARS = 500;
const MAX_TRANSCRIPT_QUOTES = 5;
const MAX_EXPORT_IMAGE_BYTES = 3 * 1024 * 1024;
const EXPORT_IMAGE_TIMEOUT_MS = 3_000;
const PNG_SIGNATURE = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

const anchoredInsightQuote = z.object({
	sourceQuote: z.string().trim().min(1).max(MAX_TRANSCRIPT_PREVIEW_CHARS),
	anchorLine: z.number().int().positive(),
});

function collectAnchoredInsightQuotes(...collections: unknown[]) {
	const quotes = new Map<string, { text: string; line: number }>();
	for (const items of collections) {
		if (!Array.isArray(items)) {
			continue;
		}
		for (const item of items) {
			const parsed = anchoredInsightQuote.safeParse(item);
			if (!parsed.success) {
				continue;
			}
			const { sourceQuote: text, anchorLine: line } = parsed.data;
			const key = createHash("sha256")
				.update(JSON.stringify([line, text]))
				.digest("hex");
			quotes.set(key, { text, line });
			if (quotes.size === MAX_TRANSCRIPT_QUOTES) {
				return quotes;
			}
		}
	}
	return quotes;
}

async function readPublishingTranscriptSources(
	{
		projectId,
		organizationId,
		userId,
		linkedTranscriptIds = [],
		transcriptIds,
	}: {
		projectId: string;
		organizationId: string | null;
		userId: string;
		linkedTranscriptIds?: string[];
		transcriptIds?: string[];
	},
	transaction?: Prisma.TransactionClient,
) {
	const client = transaction ?? db;
	const linkedIds = new Set(linkedTranscriptIds);
	const ids = [
		...new Set(
			transcriptIds?.filter((id) => linkedIds.has(id)) ?? linkedIds,
		),
	].slice(0, MAX_SOURCES);
	if (ids.length === 0) {
		return [];
	}

	const permission = {
		projectId,
		userId,
		permission: Permissions.PROJECT_READ,
	};
	const access = transaction
		? await resolveProjectPermissionDecision(permission, transaction)
		: await resolveProjectPermissionDecision(permission);
	if (!access.allowed || access.organizationId !== organizationId) {
		return [];
	}

	const tenant = organizationId
		? { organizationId }
		: { organizationId, userId };
	const rows = await client.projectMeetingTranscript.findMany({
		where: {
			...tenant,
			projectId,
			project: { organizationId, status: "ACTIVE", deletedAt: null },
			linkedMeeting: { projectId, confidential: false },
			id: { in: ids },
			contextId: { not: null },
			summary: { not: null },
		},
		select: {
			id: true,
			contextId: true,
			meetingSubject: true,
			meetingDate: true,
			summary: true,
			extractedDecisions: true,
			extractedActionItems: true,
			extractedQuestions: true,
			linkedMeeting: { select: { subject: true } },
		},
		orderBy: [{ syncedAt: "desc" }, { id: "asc" }],
	});
	const contextIds = rows.flatMap(({ contextId }) => contextId ?? []);
	if (contextIds.length === 0) {
		return [];
	}

	// A transcript mapping has no foreign key to ProjectContext. Check that the
	// source still exists without selecting its raw content.
	const [contexts, sessions] = await Promise.all([
		client.projectContext.findMany({
			where: {
				...tenant,
				projectId,
				id: { in: contextIds },
				type: "MEETING_TRANSCRIPT",
			},
			select: { id: true },
		}),
		organizationId
			? client.parlumeMeetingSession.findMany({
					where: {
						projectId,
						organizationId,
						transcriptContextId: { in: contextIds },
					},
					select: {
						transcriptContextId: true,
						confidential: true,
						transcriptDeletedAt: true,
						attendeeUserIds: true,
					},
				})
			: [],
	]);
	const existingContextIds = new Set(contexts.map(({ id }) => id));
	const sessionByContextId = new Map(
		sessions.map((session) => [session.transcriptContextId, session]),
	);
	const readable = await Promise.all(
		rows.map(async (row) => {
			const summary = row.summary?.trim();
			// Old sync writes used a prefix of the raw transcript as a preview.
			if (
				!summary ||
				summary.startsWith("## Meeting Transcript:") ||
				!row.contextId ||
				!existingContextIds.has(row.contextId)
			) {
				return null;
			}
			const session = sessionByContextId.get(row.contextId);
			if (session) {
				if (session.confidential || session.transcriptDeletedAt) {
					return null;
				}
				const attendee = {
					projectId,
					userId,
					attendeeUserIds: session.attendeeUserIds,
				};
				const readable = transaction
					? await canReadParlumeTranscript(attendee, transaction)
					: await canReadParlumeTranscript(attendee);
				if (!readable) {
					return null;
				}
			}
			return {
				id: row.id,
				title:
					resolveMeetingDisplayName({
						occurrence: row.meetingSubject,
						series: row.linkedMeeting.subject,
					}) ?? "Meeting transcript",
				summary: summary.slice(0, MAX_TRANSCRIPT_PREVIEW_CHARS),
				meetingDate: row.meetingDate,
				quotes: collectAnchoredInsightQuotes(
					row.extractedDecisions,
					row.extractedActionItems,
					row.extractedQuestions,
				),
			};
		}),
	);
	return readable.filter((row) => row !== null);
}

export async function readPublishingAssetSources({
	projectId,
	organizationId,
	userId,
	provenance,
	attachmentIds = [],
	commentIds = [],
	documentIds = [],
	linkedTranscriptIds,
	transcriptIds,
	canReadStories,
	canReadDocuments,
	transaction,
}: {
	projectId: string;
	organizationId: string | null;
	userId: string;
	provenance?: TopicProvenance;
	attachmentIds?: string[];
	commentIds?: string[];
	documentIds?: string[];
	linkedTranscriptIds?: string[];
	transcriptIds?: string[];
	canReadStories: boolean;
	canReadDocuments: boolean;
	transaction?: Prisma.TransactionClient;
}) {
	const client = transaction ?? db;
	const storyIds = provenance?.storyIds?.slice(0, MAX_SOURCES) ?? [];
	const docIds = provenance?.docIds?.slice(0, MAX_SOURCES) ?? [];
	if (transaction && canReadStories && attachmentIds.length > 0) {
		// Feature Item unlock and removal write the attachment independently of
		// Publishing's project lock. Hold the referenced source through save.
		await transaction.$queryRaw`SELECT attachment.id
			FROM story_attachment attachment
			JOIN user_story story ON story.id = attachment."storyId"
			WHERE story."projectId" = ${projectId}
				AND attachment.id IN (${Prisma.join(attachmentIds)})
			ORDER BY attachment.id FOR SHARE OF attachment`;
	}
	const [attachments, comments, documents, transcripts] = await Promise.all([
		canReadStories && (storyIds.length > 0 || attachmentIds.length > 0)
			? client.storyAttachment.findMany({
					where: {
						story: { projectId },
						deletedAt: null,
						OR: [
							{ storyId: { in: storyIds } },
							{ id: { in: attachmentIds } },
						],
					},
					select: {
						id: true,
						storyId: true,
						filename: true,
						mimeType: true,
						designation: true,
						storageKey: true,
						sourceTool: true,
						externalAuthor: true,
						externalCreatedAt: true,
						story: { select: { identifier: true } },
					},
					orderBy: [{ createdAt: "desc" }, { id: "asc" }],
					take: provenance ? MAX_SOURCES : undefined,
				})
			: [],
		canReadStories && (storyIds.length > 0 || commentIds.length > 0)
			? client.userStoryComment.findMany({
					where: {
						story: { projectId },
						organizationId,
						deletedAt: null,
						OR: [
							{ storyId: { in: storyIds } },
							{ id: { in: commentIds } },
						],
					},
					select: {
						id: true,
						content: true,
						createdAt: true,
						author: { select: { name: true } },
						story: { select: { identifier: true } },
					},
					orderBy: [{ createdAt: "desc" }, { id: "asc" }],
					take: provenance ? MAX_SOURCES : undefined,
				})
			: [],
		canReadDocuments && (docIds.length > 0 || documentIds.length > 0)
			? client.projectDocument.findMany({
					where: {
						projectId,
						id: { in: [...docIds, ...documentIds] },
					},
					select: { id: true, title: true },
					take: provenance ? MAX_SOURCES : undefined,
				})
			: [],
		readPublishingTranscriptSources(
			{
				projectId,
				organizationId,
				userId,
				linkedTranscriptIds,
				transcriptIds,
			},
			transaction,
		),
	]);
	return {
		attachments: new Map(attachments.map((item) => [item.id, item])),
		comments: new Map(comments.map((item) => [item.id, item])),
		documents: new Map(documents.map((item) => [item.id, item])),
		transcripts: new Map(transcripts.map((item) => [item.id, item])),
	};
}

type Sources = Awaited<ReturnType<typeof readPublishingAssetSources>>;
type Attachment = NonNullable<ReturnType<Sources["attachments"]["get"]>>;

export function isPublishingStillSource(attachment: Attachment) {
	return (
		attachment.designation !== "UNLOCKED" &&
		["image/png", "image/jpeg", "image/webp"].includes(attachment.mimeType)
	);
}

export async function isPublishingAttachmentAvailable(
	projectId: string,
	attachment: Attachment,
	abortSignal?: AbortSignal,
) {
	if (
		!attachment.storageKey.startsWith(
			`story-attachments/${projectId}/${attachment.storyId}/`,
		)
	) {
		return false;
	}
	try {
		const metadata = await getStorageProvider().getFileMetadata(
			attachment.storageKey,
			{
				bucket: config.storage.bucketNames.projectContexts,
				...(abortSignal ? { abortSignal } : {}),
			},
		);
		return Boolean(metadata && metadata.size > 0);
	} catch {
		return false;
	}
}

export async function getPublishingAttachmentDownload(
	projectId: string,
	attachment: Attachment,
) {
	if (!(await isPublishingAttachmentAvailable(projectId, attachment))) {
		return null;
	}
	try {
		return await getStorageProvider().getSignedUrl(attachment.storageKey, {
			bucket: config.storage.bucketNames.projectContexts,
			expiresIn: 300,
			responseContentDisposition: buildContentDisposition(
				attachment.filename,
			),
		});
	} catch {
		return null;
	}
}

function matchesRasterSignature(bytes: Buffer, mimeType: string) {
	if (bytes.length < 12) {
		return false;
	}
	switch (mimeType) {
		case "image/png":
			return bytes
				.subarray(0, PNG_SIGNATURE.length)
				.equals(PNG_SIGNATURE);
		case "image/jpeg":
			return bytes
				.subarray(0, JPEG_SIGNATURE.length)
				.equals(JPEG_SIGNATURE);
		case "image/webp":
			return (
				bytes.toString("ascii", 0, 4) === "RIFF" &&
				bytes.toString("ascii", 8, 12) === "WEBP"
			);
		default:
			return false;
	}
}

/** Called only after the current source and its asset approval are verified. */
export async function readPublishingAttachmentImageForExport(
	projectId: string,
	attachment: Attachment,
	abortSignal = AbortSignal.timeout(EXPORT_IMAGE_TIMEOUT_MS),
): Promise<string | null> {
	const { mimeType, storageKey, storyId } = attachment;
	const prefix = `story-attachments/${projectId}/${storyId}/`;
	const file = storageKey.startsWith(prefix)
		? storageKey.slice(prefix.length)
		: "";
	if (!isPublishingStillSource(attachment) || !file || /[/\\]/.test(file)) {
		return null;
	}

	const bucket = config.storage.bucketNames.projectContexts;
	try {
		const meta = await getStorageProvider().getFileMetadata(storageKey, {
			bucket,
			abortSignal,
		});
		if (!meta || !(meta.size > 0 && meta.size <= MAX_EXPORT_IMAGE_BYTES)) {
			return null;
		}
		const stream = addAbortSignal(
			abortSignal,
			await getObjectStream(storageKey, { bucket, abortSignal }),
		);
		const chunks: Buffer[] = [];
		let length = 0;
		try {
			for await (const chunk of stream) {
				const bytes = Buffer.isBuffer(chunk)
					? chunk
					: Buffer.from(chunk);
				length += bytes.length;
				if (length > meta.size) {
					return null;
				}
				chunks.push(bytes);
			}
		} finally {
			stream.destroy();
		}
		if (length !== meta.size) {
			return null;
		}
		const bytes = Buffer.concat(chunks, length);
		return matchesRasterSignature(bytes, mimeType)
			? `data:${mimeType};base64,${bytes.toString("base64")}`
			: null;
	} catch {
		return null;
	}
}
