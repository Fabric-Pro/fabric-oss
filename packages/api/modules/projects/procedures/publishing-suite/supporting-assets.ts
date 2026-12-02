import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/client";
import {
	MAX_PUBLISHING_SUPPORTING_ASSETS,
	type Prisma,
	type PublishingSupportingAsset,
	publishingAssetStatusSchema,
	updatePublishingSupportingAssets,
} from "@repo/database";
import { z } from "zod";
import { peekAuthorizedProject } from "../../../../lib/authorized-project-binding";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	getPublishingAttachmentDownload,
	isPublishingAttachmentAvailable,
	isPublishingStillSource,
	readPublishingAttachmentImageForExport,
} from "../../lib/publishing-asset-sources";
import {
	auditPublishingCommand,
	type PublishingCommandActor,
	publishingPortalActor,
} from "../../lib/publishing-command-actor";
import {
	isTranscriptQuote,
	listAvailableSupportingAttachments,
	loadSupportingAssetTopic as loadTopic,
	supportingAssetNotFound as notFound,
	resolveSupportingAssetSources as resolveSources,
	type SupportingAssetTopic,
	visibleAssetSource,
} from "../../lib/publishing-supporting-asset-access";

const route =
	"/projects/{projectId}/publishing-topics/{topicId}/supporting-assets";
const tags = ["Projects", "Publishing Suite"];
const scopeSchema = z.object({
	projectId: z.string(),
	topicId: z.string(),
	organizationId: z.string().min(1).nullable().optional(),
});
type Asset = PublishingSupportingAsset;
const labelSchema = z.string().trim().min(1).max(180);
const notesSchema = z.string().trim().max(2000);
const assetIdSchema = z.string().uuid();
const ATTACHMENT_CHECK_CONCURRENCY = 8;
const ATTACHMENT_LIST_TIMEOUT_MS = 3_000;
const readProcedure = tenantProtectedProcedure.use(
	requireProjectPermission(Permissions.PUBLISHING_TOPIC_READ),
);
const writeProcedure = tenantProtectedProcedure.use(
	requireProjectPermission(Permissions.PUBLISHING_TOPIC_UPDATE),
);

function makeAsset(
	source: Asset["source"],
	label: string,
	notes: string,
	userId: string,
	id = randomUUID(),
): Asset {
	return {
		id,
		source,
		label,
		notes,
		status: "CANDIDATE",
		createdAt: new Date().toISOString(),
		createdById: userId,
		reviewedAt: null,
		reviewedById: null,
	};
}

async function save(
	topic: SupportingAssetTopic,
	change: (
		assets: Asset[],
		transaction: Prisma.TransactionClient,
	) => Asset[] | Promise<Asset[]>,
) {
	if (!(await updatePublishingSupportingAssets(topic.scope, change))) {
		throw notFound();
	}
}

function appendAsset(assets: Asset[], asset: Asset) {
	if (assets.length >= MAX_PUBLISHING_SUPPORTING_ASSETS) {
		throw new ORPCError("BAD_REQUEST", {
			message: "This topic has reached its supporting asset limit.",
		});
	}
	return [...assets, asset];
}

export const listSupportingAssetsInput = scopeSchema.extend({
	includeAvailableAttachments: z.boolean().optional(),
});

export async function executeListSupportingAssets(
	input: z.infer<typeof listSupportingAssetsInput>,
	actor: PublishingCommandActor,
) {
	const topic = await loadTopic(input, actor.userId);
	const sources = await resolveSources(topic);
	const attachments = [...sources.attachments.values()];
	const availableAttachments = new Set<string>();
	const deadline = AbortSignal.timeout(ATTACHMENT_LIST_TIMEOUT_MS);
	for (
		let start = 0;
		start < attachments.length && !deadline.aborted;
		start += ATTACHMENT_CHECK_CONCURRENCY
	) {
		await Promise.all(
			attachments
				.slice(start, start + ATTACHMENT_CHECK_CONCURRENCY)
				.map(async (attachment) => {
					if (
						await isPublishingAttachmentAvailable(
							topic.scope.projectId,
							attachment,
							deadline,
						)
					) {
						availableAttachments.add(attachment.id);
					}
				}),
		);
	}
	const assets = topic.topic.assets.flatMap((asset) => {
		const source = visibleAssetSource(asset, topic.topic.assets, sources);
		if (!source) {
			return [];
		}
		const transcriptQuote = isTranscriptQuote(asset.source);
		const attachmentUnavailable =
			source.attachment !== null &&
			!availableAttachments.has(source.attachment.id);
		return [
			{
				id: asset.id,
				label: asset.label,
				notes: asset.notes,
				status: asset.status,
				type: transcriptQuote ? "QUOTE" : asset.source.type,
				parentId:
					asset.source.type === "STILL"
						? asset.source.parentId
						: null,
				createdAt: asset.createdAt,
				reviewedAt: asset.reviewedAt,
				author: source.author,
				speakerAttributionUnknown: transcriptQuote && !source.author,
				timestamp: source.timestamp,
				workItem: source.workItem,
				context: source.context,
				sourceUrl: source.sourceUrl,
				sourceSystem:
					"sourceSystem" in source ? source.sourceSystem : null,
				hasAttachment: Boolean(source.attachment),
				attachmentUnavailable,
				canConfirm: source.canConfirm && !attachmentUnavailable,
				canCapture:
					source.canCapture &&
					!attachmentUnavailable &&
					(asset.status === "CANDIDATE" ||
						asset.status === "CONFIRMED"),
			},
		];
	});
	const attachmentChoices = input.includeAvailableAttachments
		? (await listAvailableSupportingAttachments(topic)).map(
				(attachment) => ({
					id: attachment.id,
					filename: attachment.filename,
					workItem: attachment.story.identifier,
				}),
			)
		: undefined;
	return {
		assets,
		...(attachmentChoices
			? { availableAttachments: attachmentChoices }
			: {}),
	};
}

export const listSupportingAssetsProcedure = readProcedure
	.route({
		method: "GET",
		path: route,
		tags,
		summary: "List visible topic supporting assets",
	})
	.input(listSupportingAssetsInput)
	.handler(({ input, context }) => {
		context.resHeaders?.set("Cache-Control", "private, no-store");
		return executeListSupportingAssets(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		);
	});

export const discoverSupportingAssetsInput = scopeSchema;

export async function executeDiscoverSupportingAssets(
	input: z.infer<typeof discoverSupportingAssetsInput>,
	actor: PublishingCommandActor,
) {
	const topic = await loadTopic(input, actor.userId);
	const { attachments, comments, documents, transcripts, pmComments } =
		await resolveSources(topic, true);
	const userId = actor.userId;
	const found = [
		...Array.from(attachments.values(), (item) =>
			makeAsset(
				{ type: "ATTACHMENT", id: item.id },
				item.filename.slice(0, 180),
				"",
				userId,
			),
		),
		...Array.from(comments.values(), (item) =>
			makeAsset(
				{ type: "COMMENT", id: item.id },
				"Feature comment",
				"",
				userId,
			),
		),
		...Array.from(pmComments?.keys() ?? [], (id) =>
			makeAsset({ type: "COMMENT", id }, "PM ticket comment", "", userId),
		),
		...Array.from(documents.values(), (item) =>
			makeAsset(
				{ type: "DOCUMENT", id: item.id },
				item.title.slice(0, 180),
				"",
				userId,
			),
		),
		...Array.from(transcripts.values(), (item) =>
			makeAsset(
				{ type: "TRANSCRIPT", id: item.id },
				item.title.slice(0, 180),
				"",
				userId,
			),
		),
		...Array.from(transcripts.values()).flatMap((item) =>
			Array.from(item.quotes.keys(), (quoteKey) =>
				makeAsset(
					{ type: "TRANSCRIPT", id: `${item.id}:${quoteKey}` },
					"Meeting transcript quote",
					"",
					userId,
				),
			),
		),
	];
	let added = 0;
	await save(topic, (assets) => {
		const key = ({ source }: Asset) =>
			"id" in source ? `${source.type}:${source.id}` : null;
		const existing = new Set(assets.map(key));
		const next = found
			.filter((asset) => !existing.has(key(asset)))
			.slice(0, MAX_PUBLISHING_SUPPORTING_ASSETS - assets.length);
		added = next.length;
		return added ? [...assets, ...next] : assets;
	});
	if (added > 0) {
		auditPublishingCommand(actor, topic.scope, "discoverSupportingAssets");
	}
	return { added };
}

export const discoverSupportingAssetsProcedure = writeProcedure
	.route({
		method: "POST",
		path: `${route}/discover`,
		tags,
		summary: "Find candidates from topic sources",
	})
	.meta({ auditActivity: "never" })
	.input(discoverSupportingAssetsInput)
	.handler(({ input, context }) =>
		executeDiscoverSupportingAssets(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);

export const attachSupportingAssetInput = scopeSchema.extend({
	label: labelSchema,
	notes: notesSchema,
	source: z.discriminatedUnion("type", [
		z.object({
			type: z.literal("LINK"),
			url: z
				.string()
				.max(2000)
				.pipe(z.url({ protocol: /^https?$/ })),
		}),
		z.object({
			type: z.literal("QUOTE"),
			quote: z.string().trim().min(1).max(1500),
		}),
		z.object({ type: z.literal("ATTACHMENT"), id: z.string().min(1) }),
	]),
});

export async function executeAttachSupportingAsset(
	input: z.infer<typeof attachSupportingAssetInput>,
	actor: PublishingCommandActor,
) {
	const topic = await loadTopic(input, actor.userId);
	const asset = makeAsset(
		input.source,
		input.label,
		input.notes,
		actor.userId,
	);
	let savedId = asset.id;
	let added = false;
	await save(topic, async (assets, transaction) => {
		if (input.source.type === "ATTACHMENT") {
			const [attachment] = await listAvailableSupportingAttachments(
				topic,
				transaction,
				input.source.id,
			);
			if (!attachment) {
				throw notFound();
			}
			const existing = assets.find(
				({ source }) =>
					source.type === "ATTACHMENT" && source.id === attachment.id,
			);
			if (existing) {
				savedId = existing.id;
				return assets;
			}
		}
		added = true;
		return appendAsset(assets, asset);
	});
	if (!added) {
		return { id: savedId };
	}
	auditPublishingCommand(
		actor,
		topic.scope,
		"attachSupportingAsset",
		asset.id,
	);
	return { id: asset.id };
}

export const attachSupportingAssetProcedure = writeProcedure
	.route({
		method: "POST",
		path: route,
		tags,
		summary:
			"Attach a link, quote, or related Feature Item file to a topic",
	})
	.meta({ auditActivity: "never" })
	.input(attachSupportingAssetInput)
	.handler(({ input, context }) =>
		executeAttachSupportingAsset(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);

export const reviewSupportingAssetInput = scopeSchema.extend({
	assetId: assetIdSchema,
	label: labelSchema,
	notes: notesSchema,
	status: publishingAssetStatusSchema,
	expectedReviewedAt: z.iso.datetime().nullable(),
});

export async function executeReviewSupportingAsset(
	input: z.infer<typeof reviewSupportingAssetInput>,
	actor: PublishingCommandActor,
) {
	const topic = await loadTopic(input, actor.userId);
	const sources = await resolveSources(topic);
	const original = topic.topic.assets.find(
		(asset) => asset.id === input.assetId,
	);
	const attachment =
		original &&
		visibleAssetSource(original, topic.topic.assets, sources)?.attachment;
	if (
		input.status === "CONFIRMED" &&
		attachment &&
		!(await isPublishingAttachmentAvailable(
			topic.scope.projectId,
			attachment,
		))
	) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The source attachment is unavailable.",
		});
	}
	await save(topic, (assets) => {
		const current = assets.find((asset) => asset.id === input.assetId);
		const source = current && visibleAssetSource(current, assets, sources);
		if (!current || !source) {
			throw notFound();
		}
		if (current.reviewedAt !== input.expectedReviewedAt) {
			throw new ORPCError("CONFLICT", {
				message: "This asset changed. Refresh before reviewing it.",
			});
		}
		if (input.status === "CONFIRMED" && !source.canConfirm) {
			throw new ORPCError("BAD_REQUEST", {
				message: "This source is available as context only.",
			});
		}
		return assets.map((asset) =>
			asset.id === current.id
				? {
						...asset,
						status: input.status,
						label: input.label,
						notes: input.notes,
						reviewedAt: new Date().toISOString(),
						reviewedById: actor.userId,
					}
				: asset,
		);
	});
	auditPublishingCommand(
		actor,
		topic.scope,
		"reviewSupportingAsset",
		input.assetId,
	);
	return { saved: true };
}

export const reviewSupportingAssetProcedure = writeProcedure
	.route({
		method: "POST",
		path: `${route}/{assetId}/review`,
		tags,
		summary: "Review a topic asset",
	})
	.meta({ auditActivity: "never" })
	.input(reviewSupportingAssetInput)
	.handler(({ input, context }) =>
		executeReviewSupportingAsset(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);

export const openSupportingAssetInput = scopeSchema.extend({
	assetId: assetIdSchema,
	purpose: z.literal("export-image").optional(),
});

export async function executeOpenSupportingAsset(
	input: z.infer<typeof openSupportingAssetInput>,
	actor: PublishingCommandActor,
) {
	const topic = await loadTopic(input, actor.userId);
	const asset = topic.topic.assets.find((item) => item.id === input.assetId);
	const sources = await resolveSources(topic);
	const source =
		asset && visibleAssetSource(asset, topic.topic.assets, sources);
	if (input.purpose === "export-image") {
		if (
			asset?.status !== "CONFIRMED" ||
			!source?.canConfirm ||
			!source.attachment
		) {
			throw notFound();
		}
		const imageDataUrl = await readPublishingAttachmentImageForExport(
			topic.scope.projectId,
			source.attachment,
		);
		if (!imageDataUrl) {
			throw notFound();
		}
		return { downloadUrl: null, imageDataUrl };
	}
	if (asset?.source.type === "TRANSCRIPT") {
		const transcript = sources.transcripts.get(asset.source.id);
		if (!transcript) {
			throw notFound();
		}
		const { title, summary, meetingDate } = transcript;
		return {
			downloadUrl: null,
			transcript: { title, summary, meetingDate },
		};
	}
	if (!source?.attachment) {
		throw notFound();
	}
	return {
		downloadUrl: await getPublishingAttachmentDownload(
			topic.scope.projectId,
			source.attachment,
		),
	};
}

export const openSupportingAssetProcedure = readProcedure
	.route({
		method: "GET",
		path: `${route}/{assetId}`,
		tags,
		summary: "Open an authorized attachment or transcript summary",
	})
	.input(openSupportingAssetInput)
	.handler(({ input, context }) => {
		context.resHeaders?.set("Cache-Control", "private, no-store");
		return executeOpenSupportingAsset(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		);
	});

export const referenceSupportingAssetInput = scopeSchema.extend({
	assetId: assetIdSchema,
});

export async function executeReferenceSupportingAsset(
	input: z.infer<typeof referenceSupportingAssetInput>,
	actor: PublishingCommandActor,
) {
	const topic = await loadTopic(input, actor.userId);
	const asset = topic.topic.assets.find((item) => item.id === input.assetId);
	const source =
		asset &&
		visibleAssetSource(
			asset,
			topic.topic.assets,
			await resolveSources(topic),
		);
	if (!asset || !source) {
		throw notFound();
	}
	if (asset.status !== "CONFIRMED" || !source.canConfirm) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Confirm this asset before using it in a draft.",
		});
	}
	if (
		source.attachment &&
		!(await isPublishingAttachmentAvailable(
			topic.scope.projectId,
			source.attachment,
		))
	) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The source attachment is unavailable.",
		});
	}
	return {
		id: asset.id,
		// A saved draft can be read by people who cannot read the source meeting.
		label: isTranscriptQuote(asset.source)
			? "Meeting transcript quote"
			: asset.source.type === "TRANSCRIPT"
				? "Meeting transcript"
				: asset.label,
		anchor: `confirmed-asset-${asset.id}`,
	};
}

export const referenceSupportingAssetProcedure = writeProcedure
	.meta({ auditActivity: "never" })
	.route({
		method: "POST",
		path: `${route}/{assetId}/reference`,
		tags,
		summary: "Use a confirmed asset in a working draft",
	})
	.input(referenceSupportingAssetInput)
	.handler(({ input, context }) =>
		executeReferenceSupportingAsset(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);

export const captureSupportingStillInput = scopeSchema.extend({
	sourceAssetId: assetIdSchema,
	opportunity: labelSchema.optional(),
	guidance: notesSchema.optional(),
});

export async function executeCaptureSupportingStill(
	input: z.infer<typeof captureSupportingStillInput>,
	actor: PublishingCommandActor,
) {
	const topic = await loadTopic(input, actor.userId);
	const sources = await resolveSources(topic);
	const parent = topic.topic.assets.find(
		(asset) => asset.id === input.sourceAssetId,
	);
	const attachment =
		parent &&
		visibleAssetSource(parent, topic.topic.assets, sources)?.attachment;
	if (
		!attachment ||
		!isPublishingStillSource(attachment) ||
		!(await isPublishingAttachmentAvailable(
			topic.scope.projectId,
			attachment,
		))
	) {
		throw new ORPCError("NOT_FOUND", {
			message: "An eligible screenshot source is unavailable.",
		});
	}
	const id = randomUUID();
	await save(topic, (assets) => {
		const parent = assets.find((asset) => asset.id === input.sourceAssetId);
		const source = parent && visibleAssetSource(parent, assets, sources);
		if (
			!parent ||
			!source?.canCapture ||
			(parent.status !== "CANDIDATE" && parent.status !== "CONFIRMED")
		) {
			throw new ORPCError("NOT_FOUND", {
				message: "An eligible screenshot source is unavailable.",
			});
		}
		const still = makeAsset(
			{ type: "STILL", parentId: parent.id },
			input.opportunity ?? `Still from ${parent.label}`.slice(0, 180),
			input.guidance ?? "",
			actor.userId,
			id,
		);
		return appendAsset(assets, still);
	});
	auditPublishingCommand(actor, topic.scope, "captureSupportingStill", id);
	return { id };
}

export const captureSupportingStillProcedure = writeProcedure
	.route({
		method: "POST",
		path: `${route}/still`,
		tags,
		summary: "Derive a candidate still from an existing image",
	})
	.meta({ auditActivity: "never" })
	.input(captureSupportingStillInput)
	.handler(({ input, context }) =>
		executeCaptureSupportingStill(
			{
				...input,
				organizationId: peekAuthorizedProject()?.organizationId,
			},
			publishingPortalActor(context),
		),
	);
