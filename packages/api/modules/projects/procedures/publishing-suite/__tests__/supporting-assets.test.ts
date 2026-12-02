import type { PublishingSupportingAsset } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	read: vi.fn(),
	update: vi.fn(),
	sources: vi.fn(),
	available: vi.fn(),
	exportImage: vi.fn(),
	pmComments: vi.fn(),
	hasPermission: vi.fn(),
	audit: vi.fn(),
	updateWorkingDraftBody: vi.fn(),
	attachmentChoices: vi.fn(),
	lockAttachment: vi.fn(),
}));

vi.mock("@repo/database", async () => {
	const { z } = await import("zod");
	return {
		db: { storyAttachment: { findMany: mocks.attachmentChoices } },
		MAX_PUBLISHING_SUPPORTING_ASSETS: 100,
		publishingAssetStatusSchema: z.enum([
			"CANDIDATE",
			"NEEDS_APPROVAL",
			"INTERNAL_ONLY",
			"CONTEXT_ONLY",
			"NEEDS_CLEANUP",
			"DO_NOT_USE_EXTERNALLY",
			"CONFIRMED",
			"REJECTED",
		]),
		TopicProvenanceSchema: z.object({
			storyIds: z.array(z.string()).optional(),
			transcriptIds: z.array(z.string()).optional(),
		}),
		readPublishingSupportingAssets: mocks.read,
		updatePublishingSupportingAssets: mocks.update,
		updateWorkingDraftBody: mocks.updateWorkingDraftBody,
	};
});

vi.mock("../../../lib/publishing-suite-feature", () => ({
	assertPublishingSuiteFeatureEnabled: vi.fn(),
}));
vi.mock("../../../lib/publishing-topic-project", () => ({
	requireEligibleProjectForTopic: async () => ({
		id: "project-1",
		organizationId: "org-1",
	}),
}));
vi.mock("../../../lib/publishing-asset-sources", () => ({
	getPublishingAttachmentDownload: vi.fn(),
	isPublishingAttachmentAvailable: mocks.available,
	isPublishingStillSource: () => true,
	readPublishingAssetSources: mocks.sources,
	readPublishingAttachmentImageForExport: mocks.exportImage,
}));
vi.mock("../../../lib/publishing-pm-comments", () => ({
	readPublishingPmComments: mocks.pmComments,
}));
vi.mock("../../../../../lib/project-permission-decision", () => ({
	resolveProjectPermissionDecision: mocks.hasPermission,
}));
vi.mock("../../../lib/publishing-command-actor", () => ({
	publishingPortalActor: (context: { user: { id: string } }) => ({
		userId: context.user.id,
		via: "portal",
	}),
	auditPublishingCommand: mocks.audit,
}));
vi.mock("../../../../../orpc/procedures", () => {
	const chain = {
		use: () => chain,
		meta: () => chain,
		route: () => chain,
		input: () => chain,
		handler: (handler: unknown) => ({ handler }),
	};
	return {
		Permissions: {
			PUBLISHING_TOPIC_READ: "topic:read",
			PUBLISHING_TOPIC_UPDATE: "topic:update",
			STORY_READ: "story:read",
			DOCUMENT_READ: "document:read",
		},
		requireProjectPermission: vi.fn(),
		tenantProtectedProcedure: chain,
	};
});

import {
	assertConfirmedSupportingAssetReferences,
	saveWorkingDraftWithSupportingAssetReferences,
} from "../../../lib/publishing-supporting-asset-access";
import {
	attachSupportingAssetProcedure,
	captureSupportingStillProcedure,
	discoverSupportingAssetsProcedure,
	listSupportingAssetsProcedure,
	openSupportingAssetProcedure,
	referenceSupportingAssetProcedure,
	reviewSupportingAssetProcedure,
} from "../supporting-assets";

const scope = {
	projectId: "project-1",
	topicId: "topic-1",
	organizationId: "org-1",
};
const assetId = "314477be-aaf7-4f5f-a031-a2102bf7c20b";
const stillId = "82e22f0e-af13-46a7-8dc2-418ba39164a1";
const timestamp = "2026-11-28T15:00:00Z";
const original: PublishingSupportingAsset = {
	id: assetId,
	label: "Synthetic change preview",
	notes: "",
	status: "CANDIDATE",
	source: { type: "ATTACHMENT", id: "attachment-1" },
	createdAt: timestamp,
	createdById: "contributor",
	reviewedAt: null,
	reviewedById: null,
};

let assets: PublishingSupportingAsset[];
const transaction = {
	storyAttachment: { findMany: mocks.attachmentChoices },
	$queryRaw: mocks.lockAttachment,
};

function callHandler(procedure: object, input: object) {
	const handler = Reflect.get(procedure, "handler");
	if (typeof handler !== "function") {
		throw new Error("Expected a captured procedure handler");
	}
	return Promise.resolve(
		handler({ input, context: { user: { id: "contributor" } } }),
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	assets = [original];
	mocks.read.mockImplementation(async () => ({
		assets,
		provenance: { storyIds: ["story-1"] },
	}));
	mocks.update.mockImplementation(
		async (
			_scope,
			apply: (
				rows: PublishingSupportingAsset[],
				client: typeof transaction,
			) =>
				| PublishingSupportingAsset[]
				| Promise<PublishingSupportingAsset[]>,
		) => {
			assets = await apply(assets, transaction);
			return true;
		},
	);
	mocks.available.mockResolvedValue(true);
	mocks.attachmentChoices.mockResolvedValue([
		{
			id: "attachment-1",
			filename: "synthetic-preview.png",
			story: { identifier: "F-001" },
		},
	]);
	mocks.exportImage.mockResolvedValue(null);
	mocks.pmComments.mockResolvedValue(new Map());
	mocks.hasPermission.mockResolvedValue({
		allowed: true,
		organizationId: "org-1",
	});
	mocks.sources.mockImplementation(async ({ canReadStories }) => ({
		attachments: new Map(
			canReadStories
				? [
						[
							"attachment-1",
							{
								id: "attachment-1",
								filename: "synthetic-preview.png",
								designation: "LOCKED",
								mimeType: "image/png",
								externalAuthor: "Synthetic reviewer",
								externalCreatedAt: new Date(timestamp),
								story: { identifier: "F-001" },
							},
						],
					]
				: [],
		),
		comments: new Map(),
		documents: new Map(),
		transcripts: new Map(),
	}));
});

describe("Publishing Suite asset review", () => {
	it("lists linked files only when requested and attaches the selected file once", async () => {
		assets = [];
		await expect(
			callHandler(listSupportingAssetsProcedure, scope),
		).resolves.toEqual({ assets: [] });
		expect(mocks.attachmentChoices).not.toHaveBeenCalled();
		await expect(
			callHandler(listSupportingAssetsProcedure, {
				...scope,
				includeAvailableAttachments: true,
			}),
		).resolves.toMatchObject({
			availableAttachments: [
				{
					id: "attachment-1",
					filename: "synthetic-preview.png",
					workItem: "F-001",
				},
			],
		});
		expect(mocks.attachmentChoices).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					storyId: { in: ["story-1"] },
					story: { projectId: scope.projectId },
					deletedAt: null,
				}),
			}),
		);
		const input = {
			...scope,
			source: { type: "ATTACHMENT", id: "attachment-1" },
			label: "Selected screenshot",
			notes: "",
		};
		const first = await callHandler(attachSupportingAssetProcedure, input);
		expect(assets).toHaveLength(1);
		expect(assets[0]).toMatchObject({
			source: input.source,
			status: "CANDIDATE",
		});
		await expect(
			callHandler(attachSupportingAssetProcedure, input),
		).resolves.toEqual(first);
		expect(assets).toHaveLength(1);
		expect(mocks.lockAttachment).toHaveBeenCalled();
		expect(mocks.audit).toHaveBeenCalledTimes(1);
	});

	it("refuses an attachment removed after selection without changing topic assets", async () => {
		mocks.attachmentChoices.mockResolvedValue([]);
		await expect(
			callHandler(attachSupportingAssetProcedure, {
				...scope,
				source: { type: "ATTACHMENT", id: "removed-or-foreign" },
				label: "Selected",
				notes: "",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(assets).toEqual([original]);
		expect(mocks.audit).not.toHaveBeenCalled();
	});

	it("omits files already associated with the topic from the manual chooser", async () => {
		mocks.attachmentChoices.mockResolvedValueOnce([]);
		await expect(
			callHandler(listSupportingAssetsProcedure, {
				...scope,
				includeAvailableAttachments: true,
			}),
		).resolves.toMatchObject({
			availableAttachments: [],
		});
		expect(mocks.attachmentChoices).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					id: { notIn: ["attachment-1"] },
				}),
			}),
		);
		await expect(
			callHandler(attachSupportingAssetProcedure, {
				...scope,
				source: { type: "ATTACHMENT", id: "attachment-1" },
				label: "Same file",
				notes: "",
			}),
		).resolves.toEqual({ id: original.id });
		expect(assets).toEqual([original]);
	});

	it("rechecks the topic's linked Feature Items inside the attachment transaction", async () => {
		mocks.read
			.mockResolvedValueOnce({
				assets,
				provenance: { storyIds: ["story-1"] },
			})
			.mockResolvedValueOnce({ assets, provenance: { storyIds: [] } });
		await expect(
			callHandler(attachSupportingAssetProcedure, {
				...scope,
				source: { type: "ATTACHMENT", id: "attachment-1" },
				label: "Selected",
				notes: "",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.attachmentChoices).not.toHaveBeenCalled();
		expect(assets).toEqual([original]);
	});

	it("withholds attachment choices and attachment writes when Feature Item access is absent", async () => {
		mocks.hasPermission.mockResolvedValue({
			allowed: false,
			organizationId: scope.organizationId,
		});
		await expect(
			callHandler(listSupportingAssetsProcedure, {
				...scope,
				includeAvailableAttachments: true,
			}),
		).resolves.toMatchObject({ availableAttachments: [] });
		await expect(
			callHandler(attachSupportingAssetProcedure, {
				...scope,
				source: { type: "ATTACHMENT", id: "attachment-1" },
				label: "Selected",
				notes: "",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.attachmentChoices).not.toHaveBeenCalled();
		expect(assets).toEqual([original]);
	});
	it("discovers PM comment references without persisting or exposing the preview after access is lost", async () => {
		const reference = `pm:story-1:${"a".repeat(64)}`;
		const sources = new Map([
			[
				reference,
				{
					context: "Read this preview in the connector.",
					author: "Synthetic author",
					timestamp: new Date(timestamp),
					workItem: "F-001",
					sourceUrl: "https://example.com/work/1",
					sourceSystem: "A PM tool",
				},
			],
		]);
		mocks.pmComments.mockResolvedValue(sources);
		await expect(
			callHandler(discoverSupportingAssetsProcedure, scope),
		).resolves.toEqual({ added: 1 });
		await expect(
			callHandler(discoverSupportingAssetsProcedure, scope),
		).resolves.toEqual({ added: 0 });
		expect(assets).toContainEqual(
			expect.objectContaining({
				source: { type: "COMMENT", id: reference },
				status: "CANDIDATE",
				label: "PM ticket comment",
			}),
		);
		expect(JSON.stringify(assets)).not.toContain(
			"Read this preview in the connector.",
		);
		await expect(
			callHandler(listSupportingAssetsProcedure, scope),
		).resolves.toMatchObject({
			assets: expect.arrayContaining([
				expect.objectContaining({
					sourceSystem: "A PM tool",
					canConfirm: false,
				}),
			]),
		});
		mocks.pmComments.mockResolvedValue(new Map());
		await expect(
			callHandler(listSupportingAssetsProcedure, scope),
		).resolves.toMatchObject({
			assets: [expect.objectContaining({ id: assetId })],
		});
	});

	it("omits source-backed asset metadata without source access", async () => {
		mocks.hasPermission.mockResolvedValue({
			allowed: true,
			organizationId: "other-org",
		});
		await expect(
			callHandler(listSupportingAssetsProcedure, scope),
		).resolves.toEqual({ assets: [] });
		expect(mocks.sources).toHaveBeenCalledWith(
			expect.objectContaining({ ...scope, canReadStories: false }),
		);
		expect(mocks.available).not.toHaveBeenCalled();
	});

	it("keeps unavailable attachment context and checks a shared source only once", async () => {
		assets = [
			{ ...original, status: "CONFIRMED" },
			{
				...original,
				id: stillId,
				label: "Still from the synthetic preview",
				status: "CONFIRMED",
				source: { type: "STILL", parentId: assetId },
			},
		];
		mocks.available.mockResolvedValue(false);

		await expect(
			callHandler(listSupportingAssetsProcedure, scope),
		).resolves.toMatchObject({
			assets: [
				{
					id: assetId,
					hasAttachment: true,
					attachmentUnavailable: true,
					canConfirm: false,
					canCapture: false,
					author: "Synthetic reviewer",
					workItem: "F-001",
				},
				{
					id: stillId,
					parentId: assetId,
					attachmentUnavailable: true,
					canConfirm: false,
					canCapture: false,
				},
			],
		});
		expect(mocks.available).toHaveBeenCalledExactlyOnceWith(
			scope.projectId,
			expect.objectContaining({ id: "attachment-1" }),
			expect.any(AbortSignal),
		);

		await expect(
			callHandler(referenceSupportingAssetProcedure, {
				...scope,
				assetId: stillId,
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: "The source attachment is unavailable.",
		});
	});

	it("requires a confirmed asset when inserting or saving a reference", async () => {
		const reference = `[Synthetic change preview](/topic#confirmed-asset-${assetId})`;
		await expect(
			callHandler(referenceSupportingAssetProcedure, {
				...scope,
				assetId,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			assertConfirmedSupportingAssetReferences(
				scope,
				"contributor",
				reference,
			),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		assets = [{ ...original, status: "CONFIRMED" }];
		await expect(
			assertConfirmedSupportingAssetReferences(
				scope,
				"contributor",
				reference,
			),
		).resolves.toBeUndefined();
	});

	it("does not write a working draft with a restricted asset reference", async () => {
		assets = [{ ...original, status: "CONFIRMED" }];
		const write = vi.fn();
		mocks.updateWorkingDraftBody.mockImplementation(async (draft) => {
			await draft.checkBody({}, draft.body, scope.organizationId);
			return write(draft);
		});
		mocks.updateWorkingDraftBody.mockImplementationOnce(async (draft) => {
			assets = [{ ...original, status: "NEEDS_APPROVAL" }];
			await draft.checkBody({}, draft.body, scope.organizationId);
			return write(draft);
		});
		const input = {
			...scope,
			postType: "WEBINAR_SCRIPT" as const,
			body: `[Asset](/topic#confirmed-asset-${assetId})`,
			updatedById: "contributor",
			expectedUpdatedAt: new Date(timestamp),
		};
		await expect(
			saveWorkingDraftWithSupportingAssetReferences(input),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(write).not.toHaveBeenCalled();

		assets = [{ ...original, status: "CONFIRMED" }];
		await saveWorkingDraftWithSupportingAssetReferences(input);
		expect(write).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				topicId: input.topicId,
				projectId: input.projectId,
				postType: input.postType,
				body: input.body,
				updatedById: input.updatedById,
				expectedUpdatedAt: input.expectedUpdatedAt,
			}),
		);
	});

	it("allows a literal asset reference inside a fenced code example", async () => {
		const body = [
			"Example:",
			"```md",
			`[Asset](/topic#confirmed-asset-${assetId})`,
			"```",
		].join("\n");

		await expect(
			assertConfirmedSupportingAssetReferences(
				scope,
				"contributor",
				body,
			),
		).resolves.toBeUndefined();
		expect(mocks.read).not.toHaveBeenCalled();
	});

	it("refuses an edit made before the current asset review", async () => {
		assets = [
			{ ...original, status: "INTERNAL_ONLY", reviewedAt: timestamp },
		];
		await expect(
			callHandler(reviewSupportingAssetProcedure, {
				...scope,
				assetId,
				expectedReviewedAt: null,
				label: original.label,
				notes: "",
				status: "CONFIRMED",
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(assets[0]?.status).toBe("INTERNAL_ONLY");
		expect(mocks.audit).not.toHaveBeenCalled();
	});

	it.each(["CONTEXT_ONLY", "NEEDS_CLEANUP", "DO_NOT_USE_EXTERNALLY"])(
		"saves %s and refuses it as a draft reference or still source",
		async (status) => {
			assets = [{ ...original, status: "CONFIRMED" }];
			await expect(
				callHandler(reviewSupportingAssetProcedure, {
					...scope,
					assetId,
					expectedReviewedAt: null,
					label: original.label,
					notes: "",
					status,
				}),
			).resolves.toEqual({ saved: true });
			expect(assets[0]?.status).toBe(status);
			await expect(
				callHandler(referenceSupportingAssetProcedure, {
					...scope,
					assetId,
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			await expect(
				assertConfirmedSupportingAssetReferences(
					scope,
					"contributor",
					`[Asset](/topic#confirmed-asset-${assetId})`,
				),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			await expect(
				callHandler(captureSupportingStillProcedure, {
					...scope,
					sourceAssetId: assetId,
				}),
			).rejects.toMatchObject({ code: "NOT_FOUND" });
			expect(assets).toHaveLength(1);
		},
	);

	it("returns image bytes for export only while the asset is currently confirmed and readable", async () => {
		const input = { ...scope, assetId, purpose: "export-image" };
		const imageDataUrl = "data:image/png;base64,iVBORw0KGgo=";
		mocks.exportImage.mockResolvedValueOnce(imageDataUrl);

		await expect(
			callHandler(openSupportingAssetProcedure, input),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.exportImage).not.toHaveBeenCalled();

		assets = [{ ...original, status: "CONFIRMED" }];
		await expect(
			callHandler(openSupportingAssetProcedure, input),
		).resolves.toEqual({ downloadUrl: null, imageDataUrl });
		expect(mocks.exportImage).toHaveBeenCalledOnce();
		await expect(
			callHandler(openSupportingAssetProcedure, input),
		).rejects.toMatchObject({ code: "NOT_FOUND" });

		mocks.hasPermission.mockResolvedValue({
			allowed: false,
			organizationId: "org-1",
		});
		await expect(
			callHandler(openSupportingAssetProcedure, input),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.exportImage).toHaveBeenCalledTimes(2);
	});

	it("discovers a readable transcript once and rechecks listing, review, and open", async () => {
		const quoteKey = "a".repeat(64);
		const quote = "The sample filter worked.";
		const transcript = {
			id: "transcript-1",
			title: "Synthetic planning meeting",
			summary: "The contributor verified the fictional dashboard filter.",
			meetingDate: new Date(timestamp),
			quotes: new Map([[quoteKey, { text: quote, line: 7 }]]),
		};
		let readable = true;
		assets = [];
		mocks.read.mockImplementation(async () => ({
			assets,
			provenance: { transcriptIds: [transcript.id] },
		}));
		mocks.sources.mockImplementation(async () => ({
			attachments: new Map(),
			comments: new Map(),
			documents: new Map(),
			transcripts: new Map(readable ? [[transcript.id, transcript]] : []),
		}));

		await expect(
			callHandler(discoverSupportingAssetsProcedure, scope),
		).resolves.toEqual({ added: 2 });
		await expect(
			callHandler(discoverSupportingAssetsProcedure, scope),
		).resolves.toEqual({ added: 0 });
		expect(mocks.sources).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "contributor",
				linkedTranscriptIds: [transcript.id],
				transcriptIds: undefined,
			}),
		);
		const [candidate, quoteCandidate] = assets;
		expect(candidate).toMatchObject({
			label: transcript.title,
			status: "CANDIDATE",
			source: { type: "TRANSCRIPT", id: transcript.id },
		});
		expect(quoteCandidate).toMatchObject({
			label: "Meeting transcript quote",
			notes: "",
			status: "CANDIDATE",
			source: { type: "TRANSCRIPT", id: `${transcript.id}:${quoteKey}` },
		});
		expect(JSON.stringify(quoteCandidate)).not.toContain(quote);
		const input = { ...scope, assetId: candidate?.id };
		await expect(
			callHandler(listSupportingAssetsProcedure, scope),
		).resolves.toMatchObject({
			assets: [
				{
					id: candidate?.id,
					type: "TRANSCRIPT",
					speakerAttributionUnknown: false,
					timestamp: transcript.meetingDate,
					context: null,
				},
				{
					id: quoteCandidate?.id,
					type: "QUOTE",
					status: "CANDIDATE",
					author: null,
					speakerAttributionUnknown: true,
					timestamp: transcript.meetingDate,
					context: `${transcript.title} · Transcript line 7\n${quote}`,
				},
			],
		});
		await expect(
			callHandler(openSupportingAssetProcedure, input),
		).resolves.toEqual({
			downloadUrl: null,
			transcript: {
				title: transcript.title,
				summary: transcript.summary,
				meetingDate: transcript.meetingDate,
			},
		});
		expect(mocks.sources).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "contributor",
				linkedTranscriptIds: [transcript.id],
				transcriptIds: [transcript.id],
			}),
		);
		await expect(
			callHandler(reviewSupportingAssetProcedure, {
				...input,
				expectedReviewedAt: null,
				label: transcript.title,
				notes: "",
				status: "CONFIRMED",
			}),
		).resolves.toEqual({ saved: true });
		await expect(
			callHandler(referenceSupportingAssetProcedure, input),
		).resolves.toMatchObject({
			label: "Meeting transcript",
		});
		const quoteInput = { ...scope, assetId: quoteCandidate?.id };
		await expect(
			callHandler(referenceSupportingAssetProcedure, quoteInput),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });

		readable = false;
		await expect(
			callHandler(listSupportingAssetsProcedure, scope),
		).resolves.toEqual({ assets: [] });
		await expect(
			callHandler(referenceSupportingAssetProcedure, quoteInput),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			callHandler(openSupportingAssetProcedure, input),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			callHandler(reviewSupportingAssetProcedure, {
				...input,
				expectedReviewedAt: null,
				label: transcript.title,
				notes: "",
				status: "CONFIRMED",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(assets[0]?.status).toBe("CONFIRMED");
	});

	it("creates a new candidate that retains the original image association", async () => {
		const result = await callHandler(captureSupportingStillProcedure, {
			...scope,
			sourceAssetId: assetId,
			opportunity: "Settings preview",
			guidance: "Frame the header.",
		});
		expect(result).toMatchObject({ id: expect.any(String) });
		expect(mocks.audit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ userId: "contributor", via: "portal" }),
			scope,
			"captureSupportingStill",
			expect.any(String),
		);
		expect(assets).toEqual([
			original,
			expect.objectContaining({
				id: expect.any(String),
				status: "CANDIDATE",
				source: { type: "STILL", parentId: assetId },
				label: "Settings preview",
				notes: "Frame the header.",
				reviewedAt: null,
			}),
		]);
	});

	it("creates no candidate when the source object is unavailable", async () => {
		mocks.available.mockResolvedValue(false);
		await expect(
			callHandler(captureSupportingStillProcedure, {
				...scope,
				sourceAssetId: assetId,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.update).not.toHaveBeenCalled();
		expect(mocks.audit).not.toHaveBeenCalled();
	});

	it("withdraws a derived still reference when the parent is made internal-only", async () => {
		assets = [
			{ ...original, status: "INTERNAL_ONLY" },
			{
				...original,
				id: stillId,
				status: "CONFIRMED",
				source: { type: "STILL", parentId: assetId },
			},
		];
		await expect(
			callHandler(referenceSupportingAssetProcedure, {
				...scope,
				assetId: stillId,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});
