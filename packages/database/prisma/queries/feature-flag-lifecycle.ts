import { createHash } from "node:crypto";
import {
	FEATURE_FLAG_KEYS,
	type FeatureFlagKey,
	ORG_SCOPABLE_FLAG_KEYS,
	resolveFlag,
} from "@repo/utils/feature-flag-registry";
import { db, Prisma } from "../client";
import type { FeatureFlagLifecycle } from "../generated/client";
import { recordAuditTx } from "./audit-log";
import { getFeatureFlagRetentionPolicy } from "./feature-flag-retention-policy";
export { FEATURE_FLAG_RETENTION_DAYS } from "./feature-flag-retention-policy";

const CLEANUP_EXEMPT_FLAGS = new Set<FeatureFlagKey>([
	"FEATURE_FLAG_RETENTION",
	"PUBLISHING_SUITE",
	"PUBLISHING_SUITE_BETA_LABEL",
]);

function organizationOverrideExists() {
	return Prisma.sql`EXISTS (
		SELECT 1 FROM "organization_feature_flag_override" AS org
		WHERE org."key" = lifecycle."key"
		  AND org."key" IN (${Prisma.join(ORG_SCOPABLE_FLAG_KEYS)})
	)`;
}

export function isFeatureFlagCleanupExemptByDesign(
	key: FeatureFlagKey,
): boolean {
	return CLEANUP_EXEMPT_FLAGS.has(key);
}

export async function getFeatureFlagLifecycleStates() {
	return db.$queryRaw<
		Array<FeatureFlagLifecycle & { hasOrganizationOverrides: boolean }>
	>`
		SELECT lifecycle.*, ${organizationOverrideExists()} AS "hasOrganizationOverrides"
		FROM "feature_flag_lifecycle" AS lifecycle
		WHERE lifecycle."key" IN (${Prisma.join(FEATURE_FLAG_KEYS)})
	`;
}

export async function setFeatureFlagCleanupExemption(
	key: FeatureFlagKey,
	exempt: boolean,
	actorId: string,
): Promise<void> {
	await db.$transaction(async (tx) => {
		const changed = await tx.$executeRaw`
			INSERT INTO "feature_flag_lifecycle" ("key", "doNotAutoRemove")
			VALUES (${key}, ${exempt})
			ON CONFLICT ("key") DO UPDATE SET
				"doNotAutoRemove" = EXCLUDED."doNotAutoRemove",
				"exemptionClearedAt" = CASE
					WHEN NOT EXCLUDED."doNotAutoRemove" THEN timezone('UTC', clock_timestamp())
					ELSE "feature_flag_lifecycle"."exemptionClearedAt"
				END,
				"cleanupPromptedAt" = NULL
			WHERE "feature_flag_lifecycle"."doNotAutoRemove" IS DISTINCT FROM EXCLUDED."doNotAutoRemove"
		`;
		if (changed > 0) {
			await recordAuditTx(tx, {
				action: "featureFlag.cleanupExemptionUpdated",
				actor: { type: "user", userId: actorId },
				resource: { type: "featureFlag", id: key },
				metadata: { doNotAutoRemove: exempt },
			});
		}
	});
}

export async function markDueFeatureFlagCleanupPrompts(now = new Date()) {
	return db.$transaction(async (tx) => {
		const policy = await getFeatureFlagRetentionPolicy(tx);
		const cutoff = new Date(
			now.getTime() - policy.retentionDays * 86_400_000,
		);
		const eligibleKeys = FEATURE_FLAG_KEYS.filter(
			(key) => !isFeatureFlagCleanupExemptByDesign(key),
		);
		const count = await tx.$executeRaw`
			UPDATE "feature_flag_lifecycle" AS lifecycle
			SET "cleanupPromptedAt" = timezone('UTC', ${now}::timestamptz)
			WHERE lifecycle."key" IN (${Prisma.join(eligibleKeys)})
			  AND NOT lifecycle."doNotAutoRemove"
			  AND lifecycle."enabledSince" <= timezone('UTC', ${cutoff}::timestamptz)
			  AND (
				  lifecycle."exemptionClearedAt" IS NULL
				  OR lifecycle."exemptionClearedAt" <= timezone('UTC', ${cutoff}::timestamptz)
			  )
			  AND lifecycle."cleanupPromptedAt" IS NULL
			  AND NOT ${organizationOverrideExists()}
		`;
		return { count };
	});
}

export type FeatureFlagDisableChallenge =
	| {
			kind: "confirm";
			enabledSince: string;
			retentionDays: number;
			policyRevision: number;
	  }
	| { kind: "stale" };

function disableChallenge(
	enabledSince: Date | null | undefined,
	confirmedSince: string | undefined,
	retentionDays: number,
	policyRevision: number,
	confirmedPolicyRevision?: number,
): FeatureFlagDisableChallenge | undefined {
	if (
		confirmedSince &&
		(enabledSince?.toISOString() !== confirmedSince ||
			(confirmedPolicyRevision ?? 0) !== policyRevision)
	) {
		return { kind: "stale" };
	}
	if (
		!confirmedSince &&
		enabledSince &&
		enabledSince.getTime() <= Date.now() - retentionDays * 86_400_000
	) {
		return {
			kind: "confirm",
			enabledSince: enabledSince.toISOString(),
			retentionDays,
			policyRevision,
		};
	}
	return undefined;
}

/** Lock in the same order as the override trigger before checking the on interval. */
export async function confirmFeatureFlagDisable(
	key: FeatureFlagKey,
	confirmedSince: string | undefined,
	write: (tx: Prisma.TransactionClient) => Promise<void>,
	confirmedPolicyRevision?: number,
): Promise<FeatureFlagDisableChallenge | undefined> {
	return db.$transaction<FeatureFlagDisableChallenge | undefined>(
		async (tx) => {
			const policy = await getFeatureFlagRetentionPolicy(tx);
			const [override] = await tx.$queryRaw<Array<{ enabled: boolean }>>`
			SELECT "enabled" FROM "feature_flag_override" WHERE "key" = ${key} FOR UPDATE
		`;
			const record =
				override?.enabled && key !== "FEATURE_FLAG_RETENTION"
					? await tx.featureFlagLifecycle.findUnique({
							where: { key },
							select: { enabledSince: true },
						})
					: null;
			const enabledSince = record?.enabledSince;
			const required = disableChallenge(
				enabledSince,
				confirmedSince,
				policy.retentionDays,
				policy.revision,
				confirmedPolicyRevision,
			);
			if (required) {
				return required;
			}
			await write(tx);
			return undefined;
		},
	);
}

/** Organization acknowledgements bind the locked interval to its flag, tenant and action. */
export async function confirmOrgFeatureFlagDisable(
	key: FeatureFlagKey,
	organizationId: string,
	confirmedSince: string | undefined,
	inherit: boolean,
	write: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<FeatureFlagDisableChallenge | undefined> {
	return db.$transaction<FeatureFlagDisableChallenge | undefined>(
		async (tx) => {
			const policy = await getFeatureFlagRetentionPolicy(tx);
			const [override] = await tx.$queryRaw<
				Array<{ enabled: boolean; enabledSince: Date | null }>
			>`
			SELECT "enabled", "enabledSince" FROM "organization_feature_flag_override"
			WHERE "key" = ${key} AND "organizationId" = ${organizationId} FOR UPDATE
		`;
			const enabledSince = override?.enabled
				? override.enabledSince
				: null;
			if (
				confirmedSince &&
				(!enabledSince ||
					confirmedSince !==
						orgDisableToken(
							key,
							organizationId,
							enabledSince,
							inherit,
							policy.revision,
						))
			) {
				return { kind: "stale" };
			}
			if (
				!confirmedSince &&
				enabledSince &&
				disableChallenge(
					enabledSince,
					undefined,
					policy.retentionDays,
					policy.revision,
				)
			) {
				let disables = !inherit;
				if (inherit) {
					const [global] = await tx.$queryRaw<
						Array<{ enabled: boolean }>
					>`
					SELECT "enabled" FROM "feature_flag_override" WHERE "key" = ${key} FOR SHARE
				`;
					disables = !resolveFlag(
						key,
						{ global: global?.enabled },
						process.env,
					).enabled;
				}
				if (disables) {
					return {
						kind: "confirm",
						enabledSince: orgDisableToken(
							key,
							organizationId,
							enabledSince,
							inherit,
							policy.revision,
						),
						retentionDays: policy.retentionDays,
						policyRevision: policy.revision,
					};
				}
			}
			await write(tx);
			return undefined;
		},
	);
}

function orgDisableToken(
	key: FeatureFlagKey,
	organizationId: string,
	enabledSince: Date,
	inherit: boolean,
	policyRevision: number,
): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				key,
				organizationId,
				enabledSince.toISOString(),
				inherit ? "clear" : "set",
				policyRevision,
			]),
		)
		.digest("hex");
}
