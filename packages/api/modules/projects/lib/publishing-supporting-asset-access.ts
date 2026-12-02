import { ORPCError } from "@orpc/client";
import {
	type CheckWorkingDraftBody,
	db,
	type Prisma,
	type PublishingSupportingAsset,
	readPublishingSupportingAssets,
	TopicProvenanceSchema,
	updateWorkingDraftBody,
} from "@repo/database";
import { Permissions } from "@repo/permissions";
import { fencedCodeLines } from "@repo/utils/markdown-heading";
import { resolveProjectPermissionDecision } from "../../../lib/project-permission-decision";
import {
	isPublishingStillSource,
	readPublishingAssetSources,
} from "./publishing-asset-sources";
import { readPublishingPmComments } from "./publishing-pm-comments";
import { assertPublishingSuiteFeatureEnabled } from "./publishing-suite-feature";
import { requireEligibleProjectForTopic } from "./publishing-topic-project";

interface InputScope {
	projectId: string;
	topicId: string;
	organizationId?: string | null;
}
type Asset = PublishingSupportingAsset;

const transcriptQuoteSource = /^([^:]+):([0-9a-f]{64})$/;
const assetReference =
	/#confirmed-asset-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi;

// Older readers skip the opaque quote ID as unlinked and preserve the record.
export function isTranscriptQuote(source: Asset["source"]) {
	return (
		source.type === "TRANSCRIPT" && transcriptQuoteSource.test(source.id)
	);
}

export function supportingAssetNotFound() {
	return new ORPCError("NOT_FOUND", { message: "Topic or asset not found" });
}

export async function loadSupportingAssetTopic(
	input: InputScope,
	userId: string,
) {
	await assertPublishingSuiteFeatureEnabled(input.projectId);
	const project = await requireEligibleProjectForTopic({
		projectId: input.projectId,
		clientOrganizationId: input.organizationId,
	});
	return readSupportingAssetTopic(
		{
			projectId: project.id,
			topicId: input.topicId,
			organizationId: project.organizationId,
		},
		userId,
	);
}

async function readSupportingAssetTopic(
	scope: Required<InputScope>,
	userId: string,
	transaction?: Prisma.TransactionClient,
) {
	const topic = await readPublishingSupportingAssets(scope, transaction);
	if (!topic) {
		throw supportingAssetNotFound();
	}
	const [stories, documents] = await Promise.all([
		resolveProjectPermissionDecision(
			{
				projectId: scope.projectId,
				userId,
				permission: Permissions.STORY_READ,
			},
			transaction,
		),
		resolveProjectPermissionDecision(
			{
				projectId: scope.projectId,
				userId,
				permission: Permissions.DOCUMENT_READ,
			},
			transaction,
		),
	]);
	return {
		scope,
		topic,
		userId,
		canReadStories:
			stories.allowed && stories.organizationId === scope.organizationId,
		canReadDocuments:
			documents.allowed &&
			documents.organizationId === scope.organizationId,
	};
}

export type SupportingAssetTopic = Awaited<
	ReturnType<typeof loadSupportingAssetTopic>
>;

export async function listAvailableSupportingAttachments(
	topic: SupportingAssetTopic,
	transaction?: Prisma.TransactionClient,
	attachmentId?: string,
) {
	const current = transaction
		? await readSupportingAssetTopic(topic.scope, topic.userId, transaction)
		: topic;
	const provenance = TopicProvenanceSchema.safeParse(
		current.topic.provenance,
	);
	const storyIds = provenance.success ? (provenance.data.storyIds ?? []) : [];
	if (!current.canReadStories || storyIds.length === 0) {
		return [];
	}
	if (transaction && attachmentId) {
		await transaction.$queryRaw`SELECT attachment.id FROM story_attachment attachment
			JOIN user_story story ON story.id = attachment."storyId"
			WHERE attachment.id = ${attachmentId} AND story."projectId" = ${current.scope.projectId}
			FOR SHARE OF attachment`;
	}
	const attachedIds = current.topic.assets.flatMap(({ source }) =>
		source.type === "ATTACHMENT" ? [source.id] : [],
	);
	return (transaction ?? db).storyAttachment.findMany({
		where: {
			id: attachmentId ?? { notIn: attachedIds },
			storyId: { in: storyIds },
			story: { projectId: current.scope.projectId },
			deletedAt: null,
		},
		select: {
			id: true,
			filename: true,
			story: { select: { identifier: true } },
		},
		orderBy: [{ createdAt: "desc" }, { id: "asc" }],
		take: 100,
	});
}

export async function resolveSupportingAssetSources(
	topic: SupportingAssetTopic,
	discover = false,
	transaction?: Prisma.TransactionClient,
) {
	const assetIds = (type: "ATTACHMENT" | "COMMENT" | "DOCUMENT") =>
		topic.topic.assets.flatMap(({ source }) =>
			source.type === type ? [source.id] : [],
		);
	const provenance = TopicProvenanceSchema.safeParse(topic.topic.provenance);
	const pmReferences = assetIds("COMMENT").filter((id) =>
		id.startsWith("pm:"),
	);
	const [sources, pmComments] = await Promise.all([
		readPublishingAssetSources({
			...topic.scope,
			userId: topic.userId,
			canReadStories: topic.canReadStories,
			canReadDocuments: topic.canReadDocuments,
			provenance:
				discover && provenance.success ? provenance.data : undefined,
			linkedTranscriptIds: provenance.success
				? provenance.data.transcriptIds
				: undefined,
			transcriptIds: discover
				? undefined
				: [
						...new Set(
							topic.topic.assets.flatMap(({ source }) =>
								source.type === "TRANSCRIPT"
									? [
											transcriptQuoteSource.exec(
												source.id,
											)?.[1] ?? source.id,
										]
									: [],
							),
						),
					],
			attachmentIds: discover ? [] : assetIds("ATTACHMENT"),
			commentIds: discover
				? []
				: assetIds("COMMENT").filter((id) => !id.startsWith("pm:")),
			documentIds: discover ? [] : assetIds("DOCUMENT"),
			...(transaction ? { transaction } : {}),
		}),
		!transaction &&
		topic.canReadStories &&
		(discover || pmReferences.length > 0)
			? readPublishingPmComments({
					...topic.scope,
					userId: topic.userId,
					linkedStoryIds: provenance.success
						? (provenance.data.storyIds ?? [])
						: [],
					references: discover ? undefined : pmReferences,
				})
			: null,
	]);
	return { ...sources, pmComments };
}

type Sources = Awaited<ReturnType<typeof resolveSupportingAssetSources>>;

export function visibleAssetSource(
	asset: Asset,
	assets: Asset[],
	sources: Sources,
) {
	const assetSource = asset.source;
	const parent =
		assetSource.type === "STILL"
			? assets.find((item) => item.id === assetSource.parentId)
			: undefined;
	if (
		assetSource.type === "STILL" &&
		(!parent ||
			(parent.status !== "CANDIDATE" && parent.status !== "CONFIRMED"))
	) {
		return null;
	}
	const source = parent?.source ?? assetSource;
	switch (source.type) {
		case "ATTACHMENT": {
			const attachment = sources.attachments.get(source.id);
			if (
				!attachment ||
				(parent && !isPublishingStillSource(attachment))
			) {
				return null;
			}
			return {
				attachment,
				author: attachment.externalAuthor,
				timestamp: attachment.externalCreatedAt,
				workItem: attachment.story.identifier,
				context: null,
				sourceUrl: null,
				sourceSystem: attachment.sourceTool ?? null,
				canConfirm: attachment.designation !== "UNLOCKED",
				canCapture: !parent && isPublishingStillSource(attachment),
			};
		}
		case "COMMENT": {
			if (source.id.startsWith("pm:")) {
				const comment = sources.pmComments?.get(source.id);
				return comment
					? {
							...comment,
							attachment: null,
							canConfirm: false,
							canCapture: false,
						}
					: null;
			}
			const comment = sources.comments.get(source.id);
			return comment
				? {
						attachment: null,
						author: comment.author?.name ?? null,
						timestamp: comment.createdAt,
						workItem: comment.story.identifier,
						context: comment.content.slice(0, 1500),
						sourceUrl: null,
						canConfirm: true,
						canCapture: false,
					}
				: null;
		}
		case "DOCUMENT":
			if (!sources.documents.has(source.id)) {
				return null;
			}
			break;
		case "TRANSCRIPT": {
			const quoteSource = transcriptQuoteSource.exec(source.id);
			const transcript = sources.transcripts.get(
				quoteSource?.[1] ?? source.id,
			);
			const quoteKey = quoteSource?.[2];
			if (!transcript) {
				return null;
			}
			if (quoteKey) {
				const quote = transcript.quotes.get(quoteKey);
				return quote
					? {
							attachment: null,
							author: null,
							timestamp: transcript.meetingDate,
							workItem: null,
							context: `${transcript.title} · Transcript line ${quote.line}\n${quote.text}`,
							sourceUrl: null,
							canConfirm: true,
							canCapture: false,
						}
					: null;
			}
			break;
		}
		case "QUOTE":
		case "LINK":
			break;
		case "STILL":
			return null;
		default: {
			const unhandled: never = source;
			return unhandled;
		}
	}
	return {
		attachment: null,
		author: null,
		timestamp:
			source.type === "TRANSCRIPT"
				? (sources.transcripts.get(source.id)?.meetingDate ?? null)
				: null,
		workItem: null,
		context: source.type === "QUOTE" ? source.quote : null,
		sourceUrl: source.type === "LINK" ? source.url : null,
		canConfirm: true,
		canCapture: false,
	};
}

export async function assertConfirmedSupportingAssetReferences(
	scope: Required<InputScope>,
	userId: string,
	body: string,
	transaction?: Prisma.TransactionClient,
) {
	if (body.search(assetReference) === -1) {
		return;
	}
	const lines = body.split(/\r?\n/);
	const code = fencedCodeLines(lines, () => false);
	const ids = new Set<string>();
	for (const [index, line] of lines.entries()) {
		if (!code[index]) {
			for (const match of line.matchAll(assetReference)) {
				if (match[1]) {
					ids.add(match[1].toLowerCase());
				}
			}
		}
	}
	if (ids.size === 0) {
		return;
	}
	const topic = await readSupportingAssetTopic(scope, userId, transaction);
	const referenced = topic.topic.assets.filter((item) => ids.has(item.id));
	const parentIds = new Set(
		referenced.flatMap(({ source }) =>
			source.type === "STILL" ? [source.parentId] : [],
		),
	);
	const sources = await resolveSupportingAssetSources(
		{
			...topic,
			topic: {
				...topic.topic,
				assets: topic.topic.assets.filter(
					(item) => ids.has(item.id) || parentIds.has(item.id),
				),
			},
		},
		false,
		transaction,
	);
	for (const id of ids) {
		const asset = topic.topic.assets.find((item) => item.id === id);
		const source =
			asset && visibleAssetSource(asset, topic.topic.assets, sources);
		if (!asset || asset.status !== "CONFIRMED" || !source?.canConfirm) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Remove or review the unavailable asset reference before saving.",
			});
		}
	}
}

export function checkWorkingDraftAssetReferences(
	scope: Required<InputScope>,
	userId: string,
): CheckWorkingDraftBody {
	return async (transaction, body, organizationId) => {
		if (organizationId !== scope.organizationId) {
			throw supportingAssetNotFound();
		}
		await assertConfirmedSupportingAssetReferences(
			scope,
			userId,
			body,
			transaction,
		);
	};
}

export async function saveWorkingDraftWithSupportingAssetReferences({
	organizationId,
	...input
}: Parameters<typeof updateWorkingDraftBody>[0] & {
	organizationId: string | null;
}) {
	const { projectId, topicId, updatedById } = input;
	return input.body.search(assetReference) !== -1
		? updateWorkingDraftBody({
				...input,
				checkBody: checkWorkingDraftAssetReferences(
					{ projectId, topicId, organizationId },
					updatedById,
				),
			})
		: updateWorkingDraftBody(input);
}
