import { z } from "zod";
import { db, type Prisma } from "../../client";
import { lockProjectTenant } from "./publishing-tenant-lock";

export const publishingAssetStatusSchema = z.enum([
	"CANDIDATE",
	"NEEDS_APPROVAL",
	"CONTEXT_ONLY",
	"INTERNAL_ONLY",
	"NEEDS_CLEANUP",
	"DO_NOT_USE_EXTERNALLY",
	"CONFIRMED",
	"REJECTED",
]);

const assetSourceSchema = z.discriminatedUnion("type", [
	z.object({ type: z.literal("LINK"), url: z.url({ protocol: /^https?$/ }) }),
	z.object({ type: z.literal("QUOTE"), quote: z.string() }),
	z.object({ type: z.literal("ATTACHMENT"), id: z.string() }),
	z.object({ type: z.literal("COMMENT"), id: z.string() }),
	z.object({ type: z.literal("DOCUMENT"), id: z.string() }),
	z.object({ type: z.literal("TRANSCRIPT"), id: z.string() }),
	z.object({ type: z.literal("STILL"), parentId: z.string() }),
]);

const supportingAssetSchema = z.object({
	id: z.string(),
	label: z.string(),
	notes: z.string(),
	status: publishingAssetStatusSchema,
	source: assetSourceSchema,
	createdAt: z.iso.datetime(),
	createdById: z.string(),
	reviewedAt: z.iso.datetime().nullable(),
	reviewedById: z.string().nullable(),
});

const supportingAssetsSchema = z.array(supportingAssetSchema);

export type PublishingSupportingAsset = z.infer<typeof supportingAssetSchema>;
export const MAX_PUBLISHING_SUPPORTING_ASSETS = 100;

interface Scope {
	projectId: string;
	topicId: string;
	organizationId: string | null;
}

export async function readPublishingSupportingAssets(
	scope: Scope,
	client: Pick<Prisma.TransactionClient, "publishingTopic"> = db,
) {
	const topic = await client.publishingTopic.findFirst({
		where: {
			id: scope.topicId,
			projectId: scope.projectId,
			organizationId: scope.organizationId,
			project: {
				status: "ACTIVE",
				deletedAt: null,
				organizationId: scope.organizationId,
			},
		},
		select: { supportingAssets: true, provenance: true },
	});
	if (!topic) {
		return null;
	}
	return {
		assets: supportingAssetsSchema.parse(topic.supportingAssets),
		provenance: topic.provenance,
	};
}

export async function updatePublishingSupportingAssets(
	scope: Scope,
	update: (
		assets: PublishingSupportingAsset[],
		transaction: Prisma.TransactionClient,
	) => PublishingSupportingAsset[] | Promise<PublishingSupportingAsset[]>,
) {
	return db.$transaction(async (tx) => {
		const tenant = await lockProjectTenant(tx, scope.projectId);
		if (!tenant || tenant.organizationId !== scope.organizationId) {
			return false;
		}
		const where = {
			id: scope.topicId,
			projectId: scope.projectId,
			...tenant,
		};
		const topic = await tx.publishingTopic.findFirst({
			where,
			select: { supportingAssets: true },
		});
		if (!topic) {
			return false;
		}
		const previous = supportingAssetsSchema.parse(topic.supportingAssets);
		const supportingAssets = await update(previous, tx);
		if (supportingAssets === previous) {
			return true;
		}
		await tx.publishingTopic.update({
			where,
			data: { supportingAssets },
		});
		return true;
	});
}
