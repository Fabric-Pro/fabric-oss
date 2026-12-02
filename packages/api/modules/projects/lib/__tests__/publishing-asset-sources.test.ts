import { Readable } from "node:stream";
import { Permissions } from "@repo/permissions";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	readPublishingAssetSources,
	readPublishingAttachmentImageForExport,
} from "../publishing-asset-sources";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	transcripts: vi.fn(),
	contexts: vi.fn(),
	sessions: vi.fn(),
	canReadParlumeTranscript: vi.fn(),
	metadata: vi.fn(),
	objectStream: vi.fn(),
}));

vi.mock("@repo/config", () => ({
	config: { storage: { bucketNames: { projectContexts: "test-contexts" } } },
}));

vi.mock("@repo/storage", () => ({
	getStorageProvider: () => ({ getFileMetadata: mocks.metadata }),
	getObjectStream: mocks.objectStream,
}));

vi.mock("@repo/database", () => ({
	db: {
		projectMeetingTranscript: { findMany: mocks.transcripts },
		projectContext: { findMany: mocks.contexts },
		parlumeMeetingSession: { findMany: mocks.sessions },
	},
	resolveMeetingDisplayName: ({ occurrence }: { occurrence: string }) =>
		occurrence,
}));

vi.mock("../../../../lib/project-permission-decision", () => ({
	resolveProjectPermissionDecision: mocks.access,
}));

vi.mock("../parlume-transcript-access", () => ({
	canReadParlumeTranscript: mocks.canReadParlumeTranscript,
}));

const input = {
	projectId: "project-1",
	organizationId: "org-1",
	userId: "reader-1",
	canReadStories: false,
	canReadDocuments: false,
};

const meetingDate = new Date("2026-11-28T15:30:00Z");

function transcript(id: string, summary = "Synthetic review summary") {
	return {
		id,
		contextId: `context-${id}`,
		meetingSubject: `Meeting ${id}`,
		meetingDate,
		summary,
		linkedMeeting: { subject: "Synthetic meeting series" },
	};
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.access.mockResolvedValue({ allowed: true, organizationId: "org-1" });
	mocks.transcripts.mockResolvedValue([]);
	mocks.contexts.mockResolvedValue([]);
	mocks.sessions.mockResolvedValue([]);
});

describe("Publishing transcript sources", () => {
	it("discovers linked summaries without fetching transcript content or meeting links", async () => {
		mocks.transcripts.mockResolvedValue([
			transcript("one", "x".repeat(650)),
		]);
		mocks.contexts.mockResolvedValue([{ id: "context-one" }]);

		const sources = await readPublishingAssetSources({
			...input,
			linkedTranscriptIds: ["one", "one"],
		});

		expect(mocks.access).toHaveBeenCalledWith({
			projectId: input.projectId,
			userId: input.userId,
			permission: Permissions.PROJECT_READ,
		});
		expect(mocks.transcripts).toHaveBeenCalledWith({
			where: {
				organizationId: input.organizationId,
				projectId: input.projectId,
				project: {
					organizationId: input.organizationId,
					status: "ACTIVE",
					deletedAt: null,
				},
				linkedMeeting: {
					projectId: input.projectId,
					confidential: false,
				},
				id: { in: ["one"] },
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
		expect(mocks.contexts).toHaveBeenCalledWith({
			where: {
				organizationId: input.organizationId,
				projectId: input.projectId,
				type: "MEETING_TRANSCRIPT",
				id: { in: ["context-one"] },
			},
			select: { id: true },
		});
		expect(sources.transcripts.get("one")).toEqual({
			id: "one",
			title: "Meeting one",
			summary: "x".repeat(500),
			meetingDate,
			quotes: new Map(),
		});
	});

	it("returns only distinct, anchored excerpts from existing transcript insights", async () => {
		const verified = {
			sourceQuote: "The sample filter worked.",
			anchorLine: 7,
		};
		mocks.transcripts.mockResolvedValue([
			{
				...transcript("one"),
				extractedDecisions: [verified, { sourceQuote: "Unanchored" }],
				extractedActionItems: [verified],
				extractedQuestions: [
					{ sourceQuote: "Invalid line", anchorLine: 0 },
				],
			},
		]);
		mocks.contexts.mockResolvedValue([{ id: "context-one" }]);

		const { transcripts } = await readPublishingAssetSources({
			...input,
			linkedTranscriptIds: ["one"],
		});
		expect(
			Array.from(transcripts.get("one")?.quotes.values() ?? []),
		).toEqual([{ text: verified.sourceQuote, line: 7 }]);
	});

	it.each([
		{ allowed: false, organizationId: "org-1" },
		{ allowed: true, organizationId: "org-2" },
	])("keeps denied or tenant-mismatched transcripts out", async (access) => {
		mocks.access.mockResolvedValue(access);
		const sources = await readPublishingAssetSources({
			...input,
			linkedTranscriptIds: ["one"],
		});
		expect(sources.transcripts.size).toBe(0);
		expect(mocks.transcripts).not.toHaveBeenCalled();
	});

	it("rechecks only stored IDs still linked to the topic", async () => {
		await readPublishingAssetSources({
			...input,
			linkedTranscriptIds: ["one", "two"],
			transcriptIds: ["one", "unlinked"],
		});
		expect(mocks.transcripts).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				where: expect.objectContaining({ id: { in: ["one"] } }),
			}),
		);
	});

	it("skips a legacy preview copied from the raw transcript", async () => {
		mocks.transcripts.mockResolvedValue([
			transcript("legacy", "## Meeting Transcript: Example\nRaw speech"),
		]);
		mocks.contexts.mockResolvedValue([{ id: "context-legacy" }]);

		const sources = await readPublishingAssetSources({
			...input,
			linkedTranscriptIds: ["legacy"],
		});

		expect(sources.transcripts.size).toBe(0);
	});

	it("omits transcripts whose content was removed or whose Parlume session is restricted", async () => {
		const ids = [
			"missing",
			"empty",
			"confidential",
			"deleted",
			"denied",
			"allowed",
		];
		mocks.transcripts.mockResolvedValue(
			ids.map((id) => transcript(id, id === "empty" ? "  " : undefined)),
		);
		mocks.contexts.mockResolvedValue(
			ids.slice(1).map((id) => ({ id: `context-${id}` })),
		);
		mocks.sessions.mockResolvedValue([
			{
				transcriptContextId: "context-confidential",
				confidential: true,
				transcriptDeletedAt: null,
				attendeeUserIds: [input.userId],
			},
			{
				transcriptContextId: "context-deleted",
				confidential: false,
				transcriptDeletedAt: meetingDate,
				attendeeUserIds: [input.userId],
			},
			{
				transcriptContextId: "context-denied",
				confidential: false,
				transcriptDeletedAt: null,
				attendeeUserIds: ["another-reader"],
			},
			{
				transcriptContextId: "context-allowed",
				confidential: false,
				transcriptDeletedAt: null,
				attendeeUserIds: [input.userId],
			},
		]);
		mocks.canReadParlumeTranscript
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(true);

		const sources = await readPublishingAssetSources({
			...input,
			linkedTranscriptIds: ids,
		});

		expect([...sources.transcripts.keys()]).toEqual(["allowed"]);
		expect(mocks.canReadParlumeTranscript).toHaveBeenCalledTimes(2);
		expect(mocks.canReadParlumeTranscript).toHaveBeenLastCalledWith({
			projectId: input.projectId,
			userId: input.userId,
			attendeeUserIds: [input.userId],
		});
	});
});

describe("Publishing attachment image export", () => {
	const attachment: Parameters<
		typeof readPublishingAttachmentImageForExport
	>[1] = {
		id: "asset-source-1",
		storyId: "story-1",
		filename: "sample.png",
		mimeType: "image/png",
		designation: "LOCKED",
		storageKey: "story-attachments/project-1/story-1/sample.png",
		sourceTool: null,
		externalAuthor: null,
		externalCreatedAt: null,
		story: { identifier: "F-001" },
	};
	const image = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0w0AAAAASUVORK5CYII=",
		"base64",
	);

	it("returns approved raster bytes without a signed link", async () => {
		mocks.metadata.mockResolvedValue({ size: image.length });
		mocks.objectStream.mockResolvedValue(Readable.from([image]));

		await expect(
			readPublishingAttachmentImageForExport(input.projectId, attachment),
		).resolves.toBe(`data:image/png;base64,${image.toString("base64")}`);
		expect(mocks.objectStream).toHaveBeenCalledWith(attachment.storageKey, {
			bucket: "test-contexts",
			abortSignal: expect.any(AbortSignal),
		});
	});

	it("releases a stalled image stream when the export deadline expires", async () => {
		const controller = new AbortController();
		const stream = new Readable({ read: () => controller.abort() });
		mocks.metadata.mockResolvedValue({ size: image.length });
		mocks.objectStream.mockResolvedValue(stream);

		await expect(
			readPublishingAttachmentImageForExport(
				input.projectId,
				attachment,
				controller.signal,
			),
		).resolves.toBeNull();
		expect(stream.destroyed).toBe(true);
	});

	it("refuses disallowed and foreign keys before checking storage", async () => {
		await expect(
			readPublishingAttachmentImageForExport(input.projectId, {
				...attachment,
				mimeType: "image/svg+xml",
			}),
		).resolves.toBeNull();
		await expect(
			readPublishingAttachmentImageForExport(
				"foreign-project",
				attachment,
			),
		).resolves.toBeNull();
		expect(mocks.metadata).not.toHaveBeenCalled();
	});

	it("rejects oversized metadata before reading bytes", async () => {
		mocks.metadata.mockResolvedValue({ size: 3 * 1024 * 1024 + 1 });
		await expect(
			readPublishingAttachmentImageForExport(input.projectId, attachment),
		).resolves.toBeNull();
		expect(mocks.objectStream).not.toHaveBeenCalled();
	});

	it("rejects different sizes or a signature that does not match the recorded MIME", async () => {
		const largerStream = Readable.from([image]);
		const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
		mocks.metadata
			.mockResolvedValueOnce({ size: image.length - 1 })
			.mockResolvedValueOnce({ size: svg.length });
		mocks.objectStream
			.mockResolvedValueOnce(largerStream)
			.mockResolvedValueOnce(Readable.from([svg]));

		await expect(
			readPublishingAttachmentImageForExport(input.projectId, attachment),
		).resolves.toBeNull();
		expect(largerStream.destroyed).toBe(true);
		await expect(
			readPublishingAttachmentImageForExport(input.projectId, attachment),
		).resolves.toBeNull();
	});
});
