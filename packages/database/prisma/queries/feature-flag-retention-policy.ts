import { db, type Prisma } from "../client";
import { recordAuditTx } from "./audit-log";

export const FEATURE_FLAG_RETENTION_DAYS = 60;
export const MAX_FEATURE_FLAG_RETENTION_DAYS = 3650;

export interface FeatureFlagRetentionSettings {
	retentionDays: number;
	revision: number;
}

export async function getFeatureFlagRetentionPolicy(
	client: Prisma.TransactionClient = db,
): Promise<FeatureFlagRetentionSettings> {
	const [policy] = await client.$queryRaw<FeatureFlagRetentionSettings[]>`
		SELECT "retentionDays", "revision" FROM "feature_flag_retention_policy"
		WHERE "id" = 'deployment' FOR SHARE
	`;
	if (!policy) {
		throw new Error("Feature flag retention policy is missing");
	}
	return policy;
}

export async function getFeatureFlagCleanupProposalProjectId(): Promise<
	string | null
> {
	const policy = await db.featureFlagRetentionPolicy.findUnique({
		where: { id: "deployment" },
		select: { cleanupProposalProjectId: true },
	});
	return policy?.cleanupProposalProjectId ?? null;
}

export interface FeatureFlagCleanupProjectOption {
	id: string;
	name: string;
	organizationName: string | null;
	organizationSlug: string | null;
}

const cleanupProjectSelect = {
	id: true,
	name: true,
	organization: { select: { name: true, slug: true } },
} as const;

function toCleanupProjectOption(project: {
	id: string;
	name: string;
	organization: { name: string; slug: string | null } | null;
}): FeatureFlagCleanupProjectOption {
	return {
		id: project.id,
		name: project.name,
		organizationName: project.organization?.name ?? null,
		organizationSlug: project.organization?.slug ?? null,
	};
}

/**
 * The configured cleanup proposals project, for the instance-admin panel.
 * Deployment-wide on purpose: the instance admin picks one project in any
 * organization (or a personal one) to receive the proposals.
 */
export async function getFeatureFlagCleanupProposalProject(): Promise<FeatureFlagCleanupProjectOption | null> {
	const policy = await db.featureFlagRetentionPolicy.findUnique({
		where: { id: "deployment" },
		select: { cleanupProposalProject: { select: cleanupProjectSelect } },
	});
	return policy?.cleanupProposalProject
		? toCleanupProjectOption(policy.cleanupProposalProject)
		: null;
}

/** Instance-admin project search for the cleanup proposals project picker. */
export async function searchFeatureFlagCleanupProjects(
	search: string,
	limit = 20,
): Promise<FeatureFlagCleanupProjectOption[]> {
	const term = search.trim();
	const projects = await db.project.findMany({
		where: {
			status: { in: ["ACTIVE", "COMPLETED"] },
			...(term
				? {
						OR: [
							{ name: { contains: term, mode: "insensitive" } },
							{
								organization: {
									name: {
										contains: term,
										mode: "insensitive",
									},
								},
							},
						],
					}
				: {}),
		},
		select: cleanupProjectSelect,
		orderBy: { name: "asc" },
		take: limit,
	});
	return projects.map(toCleanupProjectOption);
}

/** Returns false when the project does not exist. */
export async function setFeatureFlagCleanupProposalProject(
	projectId: string | null,
	actorId: string,
): Promise<boolean> {
	return db.$transaction(async (tx) => {
		if (
			projectId &&
			!(await tx.project.findUnique({
				where: { id: projectId },
				select: { id: true },
			}))
		) {
			return false;
		}
		const previous = await tx.featureFlagRetentionPolicy.findUniqueOrThrow({
			where: { id: "deployment" },
			select: { cleanupProposalProjectId: true },
		});
		if (previous.cleanupProposalProjectId === projectId) {
			return true;
		}
		await tx.featureFlagRetentionPolicy.update({
			where: { id: "deployment" },
			data: { cleanupProposalProjectId: projectId },
		});
		await recordAuditTx(tx, {
			action: "featureFlag.retentionPolicyUpdated",
			actor: { type: "user", userId: actorId },
			resource: { type: "featureFlagRetentionPolicy", id: "deployment" },
			metadata: {
				previousCleanupProposalProjectId:
					previous.cleanupProposalProjectId,
				cleanupProposalProjectId: projectId,
			},
		});
		return true;
	});
}

export async function setFeatureFlagRetentionPolicy(
	retentionDays: number,
	actorId: string,
): Promise<FeatureFlagRetentionSettings> {
	if (
		!Number.isInteger(retentionDays) ||
		retentionDays < 1 ||
		retentionDays > MAX_FEATURE_FLAG_RETENTION_DAYS
	) {
		throw new Error("Retention days must be an integer between 1 and 3650");
	}
	return db.$transaction(async (tx) => {
		const [previous] = await tx.$queryRaw<FeatureFlagRetentionSettings[]>`
			SELECT "retentionDays", "revision" FROM "feature_flag_retention_policy"
			WHERE "id" = 'deployment' FOR UPDATE
		`;
		if (!previous) {
			throw new Error("Feature flag retention policy is missing");
		}
		if (retentionDays === previous.retentionDays) {
			return previous;
		}
		await tx.$executeRaw`
			UPDATE "feature_flag_retention_policy"
			SET "retentionDays" = ${retentionDays}, "revision" = "revision" + 1,
				"updatedAt" = timezone('UTC', clock_timestamp())
			WHERE "id" = 'deployment'
		`;
		await recordAuditTx(tx, {
			action: "featureFlag.retentionPolicyUpdated",
			actor: { type: "user", userId: actorId },
			resource: { type: "featureFlagRetentionPolicy", id: "deployment" },
			metadata: { previousDays: previous.retentionDays, retentionDays },
		});
		return { retentionDays, revision: previous.revision + 1 };
	});
}
