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
