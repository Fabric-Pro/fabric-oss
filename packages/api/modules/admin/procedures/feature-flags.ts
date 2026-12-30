import { ORPCError } from "@orpc/server";
import {
	adoptInheritedFlag,
	canAdoptInheritedFlag,
	clearFlagOverride,
	getAllFlagsDetailed,
	getFeatureFlagCleanupProposalProject,
	getFeatureFlagLifecycleStates,
	getFeatureFlagRetentionPolicy,
	getFeatureFlagRetentionState,
	getFlagOverrides,
	getNewDisabledFeatureFlags,
	isFeatureFlagCleanupExemptByDesign,
	markNewFeatureFlagsReviewed,
	recordAuditDurable,
	searchFeatureFlagCleanupProjects,
	setFeatureFlagCleanupExemption,
	setFeatureFlagCleanupProposalProject,
	setFeatureFlagRetentionPolicy,
	setFlagOverride,
} from "@repo/database";
import {
	FEATURE_FLAG_KEYS,
	FEATURE_FLAG_REGISTRY,
	type FeatureFlagKey,
	isFeatureFlagKey,
	isOrganizationOnlyFlag,
	isOrgScopableFlag,
} from "@repo/utils/feature-flag-registry";
import { z } from "zod";
import { markCuratedAuditWritten } from "../../../orpc/middleware/audit-timing-middleware";
import {
	adminProcedure,
	Permissions,
	requirePermission,
} from "../../../orpc/procedures";

const FLAG_CHANGED =
	"The flag or retention policy changed while you were confirming. Reload and try again.";

/** AUTHORIZATION: deployment policy is available only to instance admins. */
export const setFeatureFlagRetentionPolicyProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_EDIT))
	.meta({ auditActivity: "never" })
	.route({
		method: "PUT",
		path: "/admin/feature-flag-retention-policy",
		tags: ["Admin"],
		summary: "Set the deployment feature flag retention period",
	})
	.input(z.object({ retentionDays: z.number().int().min(1).max(3650) }))
	.handler(async ({ input, context: { user } }) => {
		const policy = await setFeatureFlagRetentionPolicy(
			input.retentionDays,
			user.id,
		);
		markCuratedAuditWritten();
		return policy;
	});

/**
 * AUTHORIZATION: instance admins only. The project receives cleanup proposals
 * for deployment-wide flags, so it may be in any organization.
 */
export const setFeatureFlagCleanupProposalProjectProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_EDIT))
	.meta({ auditActivity: "never" })
	.route({
		method: "PUT",
		path: "/admin/feature-flag-retention-policy/cleanup-proposal-project",
		tags: ["Admin"],
		summary: "Set the project that receives feature flag cleanup proposals",
	})
	.input(z.object({ projectId: z.string().min(1).nullable() }))
	.handler(async ({ input, context: { user } }) => {
		const saved = await setFeatureFlagCleanupProposalProject(
			input.projectId,
			user.id,
		);
		if (!saved) {
			throw new ORPCError("NOT_FOUND", {
				message: "Project not found.",
			});
		}
		markCuratedAuditWritten();
		return {
			cleanupProposalProject:
				await getFeatureFlagCleanupProposalProject(),
		};
	});

/** AUTHORIZATION: instance admins only; lists projects across the deployment. */
export const searchFeatureFlagCleanupProjectsProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_READ))
	.route({
		method: "GET",
		path: "/admin/feature-flag-retention-policy/cleanup-proposal-projects",
		tags: ["Admin"],
		summary: "Search projects for feature flag cleanup proposals",
	})
	.input(z.object({ search: z.string().max(200).default("") }))
	.handler(async ({ input }) => ({
		projects: await searchFeatureFlagCleanupProjects(input.search),
	}));

function cleanupTicketDraft(
	key: FeatureFlagKey,
	retentionDays: number,
): string {
	return [
		`Review removal of ${key}`,
		"",
		`This deployment-wide database override was marked for cleanup review. The current retention period is ${retentionDays} days.`,
		"Review any organization overrides and confirm that no supported deployment still needs the off path.",
		"Remove the flag and identify and remove or archive the associated dead code.",
	].join("\n");
}

/**
 * List every UI-editable flag with its resolved value and where that value
 * came from. `source` is load-bearing for the UI: an admin needs to
 * distinguish an explicit override from an inherited env-var or default.
 *
 * AUTHORIZATION: instance admin only (adminProcedure). Flags are global, not
 * tenant-scoped.
 */
export const listFeatureFlagsProcedure = adminProcedure
	// `adminProcedure` already gates on the instance-admin role. The explicit
	// permission decorator is additionally REQUIRED by packages/api/__tests__/
	// permission-coverage.test.ts, which fails any procedure file lacking one.
	// ORG_SETTINGS_* is the closest existing key; the same org-scoped-name /
	// global-procedure mismatch already exists in list-users.ts (ORG_READ).
	.use(requirePermission(Permissions.ORG_SETTINGS_READ))
	.route({
		method: "GET",
		path: "/admin/feature-flags",
		tags: ["Admin"],
		summary: "List feature flags",
		description:
			"List UI-editable feature flags with their resolved values and resolution source.",
	})
	.input(z.object({}))
	.handler(async () => {
		const [resolved, retention, retentionPolicy, cleanupProposalProject] =
			await Promise.all([
				getAllFlagsDetailed(),
				getFeatureFlagRetentionState().catch(() => null),
				getFeatureFlagRetentionPolicy(),
				getFeatureFlagCleanupProposalProject(),
			]);
		// The resolved source deliberately omits obsolete deployment overrides.
		// Reuse the flag cache to keep those rows removable by administrators.
		const overrides = await getFlagOverrides();
		const trackingEnabled = retention?.enabled ?? false;
		const lifecycle = new Map(
			trackingEnabled
				? (await getFeatureFlagLifecycleStates()).map((row) => [
						row.key,
						row,
					])
				: [],
		);

		return {
			retentionPolicy,
			cleanupProposalProject,
			// Resolved values (`enabled`, `source`) must win over registry
			// metadata: registry fields are spread first so a future
			// registry field accidentally named `enabled` or `source` can
			// never silently overwrite the real resolved value shown in
			// the UI.
			flags: resolved.map((state) => {
				const flag =
					state.key === "FEATURE_FLAG_RETENTION" && retention
						? { ...state, ...retention }
						: state;
				const organizationOnly = isOrganizationOnlyFlag(flag.key);
				const managed = lifecycle.get(flag.key);
				const exemptByDesign = isFeatureFlagCleanupExemptByDesign(
					flag.key,
				);
				const prompted = Boolean(
					!exemptByDesign &&
						flag.source === "override" &&
						flag.enabled &&
						managed?.enabledSince &&
						!managed.doNotAutoRemove &&
						!managed.hasOrganizationOverrides &&
						managed.cleanupPromptedAt,
				);
				const cleanupProposalId = prompted
					? (managed?.cleanupProposalId ?? null)
					: null;
				const cleanupDraft =
					prompted && !cleanupProposalProject
						? cleanupTicketDraft(
								flag.key,
								retentionPolicy.retentionDays,
							)
						: null;
				return {
					...FEATURE_FLAG_REGISTRY[flag.key],
					...flag,
					orgScopable: isOrgScopableFlag(flag.key),
					cleanupExemptByDesign: exemptByDesign,
					organizationOnly,
					hasIgnoredOverride:
						organizationOnly && overrides.has(flag.key),
					canAdoptInherited:
						!organizationOnly && canAdoptInheritedFlag(flag.key),
					lifecycle: trackingEnabled
						? {
								doNotAutoRemove:
									managed?.doNotAutoRemove ?? false,
								exemptByDesign,
								cleanupPrompted: prompted,
								cleanupDraft,
								cleanupProposalId,
							}
						: null,
				};
			}),
		};
	});

/**
 * Flip one flag globally.
 *
 * The key is validated against the registry rather than trusted from input:
 * the override table must never hold a row for a flag that no longer exists,
 * since such a row is silently ignored on read (see `getFlagOverrides`) and
 * would look like a working toggle to whoever set it.
 */
export const setFeatureFlagProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_EDIT))
	.meta({ auditActivity: "never" })
	.route({
		method: "PUT",
		path: "/admin/feature-flags/{key}",
		tags: ["Admin"],
		summary: "Set a feature flag",
		description:
			"Enable or disable a feature flag for the whole deployment.",
	})
	.input(
		z.object({
			key: z.string(),
			enabled: z.boolean(),
			confirmedSince: z.iso.datetime().optional(),
			confirmedPolicyRevision: z.number().int().nonnegative().optional(),
			adoptInherited: z.boolean().optional(),
			verifiedWorkerEnabled: z.boolean().optional(),
		}),
	)
	.output(
		z.object({
			success: z.boolean(),
			enabled: z.boolean(),
			confirmDisableSince: z.string().optional(),
			retentionDays: z.number().optional(),
			policyRevision: z.number().optional(),
		}),
	)
	.handler(async ({ input, context: { user } }) => {
		if (!isFeatureFlagKey(input.key)) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Unknown feature flag: ${input.key}`,
			});
		}

		if (isOrganizationOnlyFlag(input.key)) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Configure this flag for each organization on its admin page.",
			});
		}
		if (input.adoptInherited) {
			if (
				typeof input.verifiedWorkerEnabled !== "boolean" ||
				input.verifiedWorkerEnabled !== input.enabled
			) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Confirm the value you checked on every serving worker before adopting this flag.",
				});
			}
			if (
				!(await adoptInheritedFlag(
					input.key,
					input.enabled,
					user.id,
					input.verifiedWorkerEnabled,
				))
			) {
				throw new ORPCError("CONFLICT", {
					message:
						"The inherited flag value cannot be adopted. Review its current value and source.",
				});
			}
			markCuratedAuditWritten();
			return { success: true, enabled: input.enabled };
		}

		const before = (await getAllFlagsDetailed()).find(
			(f) => f.key === input.key,
		);

		const confirmation =
			!input.enabled &&
			(input.confirmedSince ||
				(await getFeatureFlagRetentionState()).enabled)
				? { enabledSince: input.confirmedSince }
				: undefined;
		const required = await setFlagOverride({
			key: input.key,
			enabled: input.enabled,
			updatedBy: user.id,
			...(input.confirmedPolicyRevision === undefined
				? {}
				: { confirmedPolicyRevision: input.confirmedPolicyRevision }),
			...(confirmation ? { confirmation } : {}),
		});
		if (required?.kind === "stale") {
			throw new ORPCError("CONFLICT", { message: FLAG_CHANGED });
		}
		if (required?.kind === "confirm") {
			return {
				success: false,
				enabled: true,
				confirmDisableSince: required.enabledSince,
				retentionDays: required.retentionDays,
				policyRevision: required.policyRevision,
			};
		}

		// Durable rather than fire-and-forget so a caller awaiting this
		// handler observes the audit write's outcome. This does NOT make the
		// change atomic: `setFlagOverride` above already committed, so if
		// this write throws, the flag has changed but the client is told the
		// request failed and the audit row is missing. `recordAuditTx`
		// (packages/database/prisma/queries/audit-log.ts) exists for
		// mutations that must not happen at all if the audit row can't be
		// persisted, by writing both inside the same transaction — using it
		// here would require `setFlagOverride` to accept a
		// `Prisma.TransactionClient`, which is out of scope for this change.
		await recordAuditDurable({
			action: "featureFlag.updated",
			severity: "warning",
			actor: { type: "user", userId: user.id },
			resource: { type: "featureFlag", id: input.key },
			metadata: {
				previousValue: before?.enabled ?? null,
				previousSource: before?.source ?? null,
				newValue: input.enabled,
			},
		});

		return { success: true, enabled: input.enabled };
	});

/**
 * Clear a flag's override, returning it to its env/registry-resolved default.
 *
 * This is the inverse of `set` and the ONLY way to move a flag's source back to
 * "env"/"default" from the UI: `set` always writes a row (source stays
 * "override"), so without this an admin could never undo a toggle to its
 * inherited value — cleanup would require raw SQL. `clearFlagOverride` is
 * idempotent, so resetting an already-default flag is a harmless no-op.
 */
export const resetFeatureFlagProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_EDIT))
	.meta({ auditActivity: "never" })
	.route({
		method: "DELETE",
		path: "/admin/feature-flags/{key}",
		tags: ["Admin"],
		summary: "Reset a feature flag to its default",
		description:
			"Delete a feature flag's override, returning it to its environment/registry-resolved value.",
	})
	.input(
		z.object({
			key: z.string(),
			confirmedSince: z.iso.datetime().optional(),
			confirmedPolicyRevision: z.number().int().nonnegative().optional(),
		}),
	)
	.output(
		z.object({
			success: z.boolean(),
			enabled: z.boolean(),
			source: z.enum(["org-override", "override", "env", "default"]),
			confirmDisableSince: z.string().optional(),
			retentionDays: z.number().optional(),
			policyRevision: z.number().optional(),
		}),
	)
	.handler(async ({ input, context: { user } }) => {
		if (!isFeatureFlagKey(input.key)) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Unknown feature flag: ${input.key}`,
			});
		}

		const before = (await getAllFlagsDetailed()).find(
			(f) => f.key === input.key,
		);

		const required =
			input.confirmedSince ||
			(await getFeatureFlagRetentionState()).enabled
				? await clearFlagOverride(
						input.key,
						{
							enabledSince: input.confirmedSince,
						},
						input.confirmedPolicyRevision,
					)
				: await clearFlagOverride(input.key);
		if (required?.kind === "stale") {
			throw new ORPCError("CONFLICT", { message: FLAG_CHANGED });
		}
		if (required?.kind === "confirm") {
			return {
				success: false,
				enabled: true,
				source: "override" as const,
				confirmDisableSince: required.enabledSince,
				retentionDays: required.retentionDays,
				policyRevision: required.policyRevision,
			};
		}

		// Re-resolve AFTER the clear (clearFlagOverride busts the cache) so the
		// caller gets the authoritative post-reset value and source to patch
		// its UI with — mirroring how the panel patches from `set`'s result
		// rather than refetching, which on multi-replica deployments can race a
		// stale replica and flip the row back (see #2138 final review).
		const after = (await getAllFlagsDetailed()).find(
			(f) => f.key === input.key,
		);

		// Same durability/atomicity note as `set`: the delete has already
		// committed, so a failed audit write reports failure for a change that
		// happened. Recorded as a distinct `featureFlag.reset` action so the
		// trail shows an override being cleared, not merely toggled.
		await recordAuditDurable({
			action: "featureFlag.reset",
			severity: "warning",
			actor: { type: "user", userId: user.id },
			resource: { type: "featureFlag", id: input.key },
			metadata: {
				previousValue: before?.enabled ?? null,
				previousSource: before?.source ?? null,
				newValue: after?.enabled ?? null,
				newSource: after?.source ?? null,
			},
		});

		return {
			success: true,
			enabled: after?.enabled ?? false,
			source: after?.source ?? "default",
		};
	});

/** AUTHORIZATION: only instance admins can change global cleanup policy. */
export const setFeatureFlagCleanupExemptionProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_EDIT))
	.route({
		method: "PUT",
		path: "/admin/feature-flags/{key}/cleanup-exemption",
		tags: ["Admin"],
		summary: "Set a feature flag cleanup exemption",
	})
	.input(z.object({ key: z.string(), exempt: z.boolean() }))
	.handler(async ({ input, context: { user } }) => {
		if (!(await getFeatureFlagRetentionState()).enabled) {
			throw new ORPCError("NOT_FOUND");
		}
		if (
			!isFeatureFlagKey(input.key) ||
			isFeatureFlagCleanupExemptByDesign(input.key)
		) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"This flag does not have configurable cleanup prompts.",
			});
		}
		await setFeatureFlagCleanupExemption(input.key, input.exempt, user.id);
		markCuratedAuditWritten();
		return { doNotAutoRemove: input.exempt };
	});

/**
 * Flags an upgrade added that are still off and unreviewed. Reading never
 * changes a flag's state; it only records registry keys the installation has
 * not seen before.
 *
 * AUTHORIZATION: instance admin only (adminProcedure).
 */
export const listNewDisabledFeatureFlagsProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_READ))
	.route({
		method: "GET",
		path: "/admin/feature-flags/new-disabled",
		tags: ["Admin"],
		summary: "List new disabled feature flags",
		description:
			"List feature flags added by an upgrade that are still disabled and not yet reviewed.",
	})
	.input(z.object({}))
	.handler(async () => ({ flags: await getNewDisabledFeatureFlags() }));

/** AUTHORIZATION: instance admin only. Marks flags reviewed for the installation. */
export const markNewFeatureFlagsReviewedProcedure = adminProcedure
	.use(requirePermission(Permissions.ORG_SETTINGS_EDIT))
	.meta({ auditActivity: "never" })
	.route({
		method: "POST",
		path: "/admin/feature-flags/new-disabled/review",
		tags: ["Admin"],
		summary: "Mark new feature flags as reviewed",
	})
	.input(
		z.object({
			keys: z
				.array(
					z.custom<FeatureFlagKey>(
						(value) =>
							typeof value === "string" &&
							isFeatureFlagKey(value),
						{ message: "Unknown feature flag" },
					),
				)
				.min(1)
				.max(FEATURE_FLAG_KEYS.length),
		}),
	)
	.handler(async ({ input, context: { user } }) => {
		const reviewed = await markNewFeatureFlagsReviewed(input.keys, user.id);
		await recordAuditDurable({
			action: "featureFlag.newFlagsReviewed",
			actor: { type: "user", userId: user.id },
			resource: { type: "featureFlag", id: "new-disabled" },
			metadata: { keys: input.keys, reviewed },
		});
		return { reviewed };
	});
