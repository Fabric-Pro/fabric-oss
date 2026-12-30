/**
 * Flag command results and instance-admin authorization.
 *
 * Follows the mocking + invocation pattern established by
 * `list-users.test.ts` (spread-the-actual `@repo/database` mock so the
 * procedure builder's transitive deps keep working) and
 * `list-personal-meetings.test.ts` (`procedure["~orpc"].handler(...)` for
 * direct invocation for command results). Authorization cases run the chain
 * through oRPC call().
 */
import { call } from "@orpc/server";
import { ORG_SCOPABLE_FLAG_KEYS } from "@repo/utils/feature-flag-registry";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	getAllFlagsDetailed: vi.fn(),
	getFlagOverrides: vi.fn(),
	getFeatureFlagLifecycleStates: vi.fn(),
	getFeatureFlagRetentionState: vi.fn(),
	getFeatureFlagRetentionPolicy: vi.fn(),
	setFeatureFlagRetentionPolicy: vi.fn(),
	getFeatureFlagCleanupProposalProject: vi.fn(),
	setFeatureFlagCleanupProposalProject: vi.fn(),
	searchFeatureFlagCleanupProjects: vi.fn(),
	adoptInheritedFlag: vi.fn(),
	setFeatureFlagCleanupExemption: vi.fn(),
	setFlagOverride: vi.fn(),
	clearFlagOverride: vi.fn(),
	recordAuditDurable: vi.fn(),
	getNewDisabledFeatureFlags: vi.fn(),
	markNewFeatureFlagsReviewed: vi.fn(),
}));

// `importOriginal` lets the procedures' transitive dependencies (tenant
// context helpers, etc.) keep working. We only override the symbols our
// handlers call directly.
vi.mock("@repo/database", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		getAllFlagsDetailed: mocks.getAllFlagsDetailed,
		getFlagOverrides: mocks.getFlagOverrides,
		getFeatureFlagLifecycleStates: mocks.getFeatureFlagLifecycleStates,
		getFeatureFlagRetentionState: mocks.getFeatureFlagRetentionState,
		getFeatureFlagRetentionPolicy: mocks.getFeatureFlagRetentionPolicy,
		setFeatureFlagRetentionPolicy: mocks.setFeatureFlagRetentionPolicy,
		getFeatureFlagCleanupProposalProject:
			mocks.getFeatureFlagCleanupProposalProject,
		setFeatureFlagCleanupProposalProject:
			mocks.setFeatureFlagCleanupProposalProject,
		searchFeatureFlagCleanupProjects:
			mocks.searchFeatureFlagCleanupProjects,
		adoptInheritedFlag: mocks.adoptInheritedFlag,
		setFeatureFlagCleanupExemption: mocks.setFeatureFlagCleanupExemption,
		setFlagOverride: mocks.setFlagOverride,
		clearFlagOverride: mocks.clearFlagOverride,
		recordAuditDurable: mocks.recordAuditDurable,
		getNewDisabledFeatureFlags: mocks.getNewDisabledFeatureFlags,
		markNewFeatureFlagsReviewed: mocks.markNewFeatureFlagsReviewed,
	};
});

// `protectedProcedure` imports lazily from `@repo/payments` only on the
// catch path of the AI-usage-limit error mapper, but the procedures module
// re-exports its types eagerly. Stub the whole package so module load
// doesn't blow up (mirrors list-users.test.ts).
vi.mock("@repo/payments", () => ({
	AiUsageLimitExceededError: class {},
}));

vi.mock("@repo/auth", () => ({
	auth: { api: { getSession: mocks.getSession } },
}));

const { passThrough } = vi.hoisted(() => ({
	passThrough: async () => {
		const { os } = await import("@orpc/server");
		return os.middleware(async ({ next }) => next());
	},
}));
vi.mock("../../../../orpc/middleware/rpc-rate-limit-middleware", async () => ({
	rpcRateLimitMiddleware: await passThrough(),
}));
vi.mock("../../../../orpc/middleware/touch-last-seen", async () => ({
	touchLastSeenMiddleware: await passThrough(),
}));
vi.mock("../../../../orpc/middleware/audit-error-middleware", async () => ({
	auditErrorMiddleware: await passThrough(),
}));
vi.mock("../../../../orpc/middleware/audit-activity-middleware", async () => ({
	auditActivityMiddleware: await passThrough(),
}));

import {
	listFeatureFlagsProcedure,
	listNewDisabledFeatureFlagsProcedure,
	markNewFeatureFlagsReviewedProcedure,
	resetFeatureFlagProcedure,
	setFeatureFlagCleanupExemptionProcedure,
	setFeatureFlagCleanupProposalProjectProcedure,
	setFeatureFlagProcedure,
	setFeatureFlagRetentionPolicyProcedure,
} from "../feature-flags";

const admin = { id: "user_admin", role: "admin" };

function callHandler(procedure: unknown, input: unknown, user = admin) {
	return (
		procedure as {
			"~orpc": {
				handler: (a: {
					input: unknown;
					context: unknown;
					errors: unknown;
				}) => Promise<unknown>;
			};
		}
	)["~orpc"].handler({ input, context: { user }, errors: {} });
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getSession.mockResolvedValue(null);
	mocks.getFlagOverrides.mockResolvedValue(new Map());
	mocks.getFeatureFlagRetentionPolicy.mockResolvedValue({
		retentionDays: 60,
		revision: 0,
	});
	mocks.getFeatureFlagRetentionState.mockResolvedValue({
		enabled: false,
		source: "default",
	});
	mocks.getFeatureFlagCleanupProposalProject.mockResolvedValue(null);
});

const cleanupProject = {
	id: "project_example",
	name: "Example project",
	organizationName: "Example Org",
	organizationSlug: "example-org",
};

describe("admin.featureFlags.setCleanupProposalProject", () => {
	it("saves an existing project and returns it", async () => {
		mocks.setFeatureFlagCleanupProposalProject.mockResolvedValue(true);
		mocks.getFeatureFlagCleanupProposalProject.mockResolvedValue(
			cleanupProject,
		);
		await expect(
			callHandler(setFeatureFlagCleanupProposalProjectProcedure, {
				projectId: cleanupProject.id,
			}),
		).resolves.toEqual({ cleanupProposalProject: cleanupProject });
		expect(mocks.setFeatureFlagCleanupProposalProject).toHaveBeenCalledWith(
			cleanupProject.id,
			admin.id,
		);
	});

	it("rejects a project that does not exist", async () => {
		mocks.setFeatureFlagCleanupProposalProject.mockResolvedValue(false);
		await expect(
			callHandler(setFeatureFlagCleanupProposalProjectProcedure, {
				projectId: "missing",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("admin.featureFlags.list cleanup proposals", () => {
	const key = "PERSONAL_MEETINGS";
	beforeEach(() => {
		mocks.getFeatureFlagRetentionState.mockResolvedValue({
			enabled: true,
			source: "override",
		});
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key, enabled: true, source: "override" },
		]);
	});

	it("links the filed proposal and drops the copyable draft when a project is configured", async () => {
		mocks.getFeatureFlagCleanupProposalProject.mockResolvedValue(
			cleanupProject,
		);
		mocks.getFeatureFlagLifecycleStates.mockResolvedValue([
			{
				key,
				enabledSince: new Date("2026-01-01"),
				doNotAutoRemove: false,
				cleanupPromptedAt: new Date("2026-03-03"),
				cleanupProposalId: "proposal_example",
				hasOrganizationOverrides: false,
			},
		]);
		await expect(
			callHandler(listFeatureFlagsProcedure, {}),
		).resolves.toMatchObject({
			cleanupProposalProject: cleanupProject,
			flags: [
				{
					lifecycle: {
						cleanupPrompted: true,
						cleanupProposalId: "proposal_example",
						cleanupDraft: null,
					},
				},
			],
		});
	});

	it("reports no proposal for a flag that is not prompted", async () => {
		mocks.getFeatureFlagCleanupProposalProject.mockResolvedValue(
			cleanupProject,
		);
		mocks.getFeatureFlagLifecycleStates.mockResolvedValue([
			{
				key,
				enabledSince: new Date(),
				doNotAutoRemove: false,
				cleanupPromptedAt: null,
				cleanupProposalId: null,
				hasOrganizationOverrides: false,
			},
		]);
		await expect(
			callHandler(listFeatureFlagsProcedure, {}),
		).resolves.toMatchObject({
			flags: [
				{
					lifecycle: {
						cleanupPrompted: false,
						cleanupProposalId: null,
						cleanupDraft: null,
					},
				},
			],
		});
	});
});

describe("admin.featureFlags.setRetentionPolicy", () => {
	it("writes the approved deployment policy as the authenticated operator", async () => {
		mocks.setFeatureFlagRetentionPolicy.mockResolvedValue({
			retentionDays: 90,
			revision: 1,
		});
		await expect(
			callHandler(setFeatureFlagRetentionPolicyProcedure, {
				retentionDays: 90,
			}),
		).resolves.toEqual({ retentionDays: 90, revision: 1 });
		expect(mocks.setFeatureFlagRetentionPolicy).toHaveBeenCalledWith(
			90,
			admin.id,
		);
	});

	it("refuses a caller without an instance-admin session", async () => {
		await expect(
			call(
				setFeatureFlagRetentionPolicyProcedure,
				{ retentionDays: 90 },
				{ context: { headers: new Headers() } },
			),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		expect(mocks.setFeatureFlagRetentionPolicy).not.toHaveBeenCalled();
	});
});

describe("organization-only flags", () => {
	const key = "CROSS_PROJECT_AI_CONTEXT";
	it.each([true, false])(
		"surfaces ignored legacy overrides even when the stored value is %s",
		async (enabled) => {
			mocks.getAllFlagsDetailed.mockResolvedValue([
				{ key, enabled: false, source: "default" },
			]);
			mocks.getFlagOverrides.mockResolvedValue(new Map([[key, enabled]]));
			await expect(
				callHandler(listFeatureFlagsProcedure, {}),
			).resolves.toMatchObject({
				flags: [
					{
						key,
						organizationOnly: true,
						hasIgnoredOverride: true,
						enabled: false,
						canAdoptInherited: false,
					},
				],
			});
		},
	);
	it.each([true, false])(
		"rejects global writes before mutation or adoption (adopt %s)",
		async (adoptInherited) => {
			await expect(
				callHandler(setFeatureFlagProcedure, {
					key,
					enabled: true,
					adoptInherited,
					verifiedWorkerEnabled: true,
				}),
			).rejects.toMatchObject({
				code: "BAD_REQUEST",
				message: expect.stringContaining("each organization"),
			});
			expect(mocks.setFlagOverride).not.toHaveBeenCalled();
			expect(mocks.adoptInheritedFlag).not.toHaveBeenCalled();
			expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
		},
	);
});
describe("admin.featureFlags.list", () => {
	it("keeps the Living Documents emergency brake outside adoption without changing its cleanup protection", async () => {
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "LIVING_DOCS_REFRESH_SWEEP", enabled: true, source: "env" },
		]);
		await expect(
			callHandler(listFeatureFlagsProcedure, {}),
		).resolves.toMatchObject({
			flags: [
				{
					key: "LIVING_DOCS_REFRESH_SWEEP",
					canAdoptInherited: false,
					cleanupExemptByDesign: false,
				},
			],
		});
	});
	it("keeps existing draft wording accurate when the retention period increases", async () => {
		mocks.getFeatureFlagRetentionPolicy.mockResolvedValue({
			retentionDays: 90,
			revision: 1,
		});
		mocks.getFeatureFlagRetentionState.mockResolvedValue({
			enabled: true,
			source: "override",
		});
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: true, source: "override" },
		]);
		mocks.getFeatureFlagLifecycleStates.mockResolvedValue([
			{
				key: "PERSONAL_MEETINGS",
				enabledSince: new Date("2026-01-01"),
				doNotAutoRemove: false,
				cleanupPromptedAt: new Date("2026-03-03"),
				hasOrganizationOverrides: false,
			},
		]);
		await expect(
			callHandler(listFeatureFlagsProcedure, {}),
		).resolves.toMatchObject({
			retentionPolicy: { retentionDays: 90, revision: 1 },
			flags: [
				{
					lifecycle: {
						cleanupDraft: expect.stringContaining(
							"was marked for cleanup review. The current retention period is 90 days.",
						),
					},
				},
			],
		});
	});
	it("shows a cleanup draft for a qualifying global override without organization settings", async () => {
		const key = "CLI_CONNECTION_NUDGE";
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key, enabled: true, source: "override" },
		]);
		mocks.getFeatureFlagRetentionState.mockResolvedValue({
			enabled: true,
			source: "override",
		});
		const prompted = {
			key,
			enabledSince: new Date("2026-01-01T00:00:00.000Z"),
			doNotAutoRemove: false,
			cleanupPromptedAt: new Date("2026-04-01T00:00:00.000Z"),
		};
		mocks.getFeatureFlagLifecycleStates.mockResolvedValue([
			{ ...prompted, hasOrganizationOverrides: false },
		]);

		await expect(
			callHandler(listFeatureFlagsProcedure, {}),
		).resolves.toMatchObject({
			flags: [
				{
					key,
					orgScopable: true,
					lifecycle: {
						exemptByDesign: false,
						cleanupDraft: expect.stringMatching(
							/CLI_CONNECTION_NUDGE[\s\S]+organization overrides[\s\S]+associated dead code/,
						),
					},
				},
			],
		});

		mocks.getFeatureFlagLifecycleStates.mockResolvedValue([
			{ ...prompted, hasOrganizationOverrides: true },
		]);
		await expect(
			callHandler(listFeatureFlagsProcedure, {}),
		).resolves.toMatchObject({
			flags: [
				{
					key,
					lifecycle: { exemptByDesign: false, cleanupDraft: null },
				},
			],
		});
	});

	it("returns registry metadata joined with the resolved value", async () => {
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: true, source: "override" },
		]);

		const result = (await callHandler(listFeatureFlagsProcedure, {})) as {
			flags: Array<Record<string, unknown>>;
		};

		expect(result.flags).toHaveLength(1);
		expect(result.flags[0]).toMatchObject({
			key: "PERSONAL_MEETINGS",
			enabled: true,
			source: "override",
			label: "Personal meetings in Meeting Digest",
			envVar: "FABRIC_FEATURE_PERSONAL_MEETINGS",
		});
	});

	// The registry declares `orgScopable` as an optional `true`, so most
	// entries do not carry the property at all. The wire answer must be a
	// boolean on EVERY flag — a client deciding whether to offer a
	// per-organization control should not have to distinguish `false` from
	// absent.
	it("answers orgScopable as a boolean for a flag that is not scopable", async () => {
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: true, source: "override" },
		]);

		const result = (await callHandler(listFeatureFlagsProcedure, {})) as {
			flags: Array<Record<string, unknown>>;
		};

		expect(result.flags[0].orgScopable).toBe(false);
	});

	it("answers orgScopable as true for a flag the resolver honours per organization", async () => {
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{
				key: ORG_SCOPABLE_FLAG_KEYS[0],
				enabled: false,
				source: "default",
			},
		]);

		const result = (await callHandler(listFeatureFlagsProcedure, {})) as {
			flags: Array<Record<string, unknown>>;
		};

		expect(result.flags[0].orgScopable).toBe(true);
	});
});

describe("instance-admin feature flag lifecycle", () => {
	const input = { key: "CLI_CONNECTION_NUDGE", exempt: true };

	it("requires a session for reads and writes even when given a bearer key", async () => {
		const context = {
			headers: new Headers({
				authorization: "Bearer example-tenant-key",
			}),
		};
		await expect(
			call(listFeatureFlagsProcedure, {}, { context }),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		await expect(
			call(
				setFeatureFlagRetentionPolicyProcedure,
				{ retentionDays: 90 },
				{ context },
			),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		await expect(
			call(setFeatureFlagCleanupExemptionProcedure, input, { context }),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		expect(mocks.getAllFlagsDetailed).not.toHaveBeenCalled();
		expect(mocks.setFeatureFlagCleanupExemption).not.toHaveBeenCalled();
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
	});

	it("rejects a signed-in organization administrator without platform authority", async () => {
		mocks.getSession.mockResolvedValue({
			session: { activeOrganizationId: "example-org" },
			user: { id: "example-org-admin", role: "user" },
		});
		const context = { headers: new Headers() };
		await expect(
			call(listFeatureFlagsProcedure, {}, { context }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			call(
				setFeatureFlagRetentionPolicyProcedure,
				{ retentionDays: 90 },
				{ context },
			),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			call(setFeatureFlagCleanupExemptionProcedure, input, { context }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.getAllFlagsDetailed).not.toHaveBeenCalled();
		expect(mocks.setFeatureFlagCleanupExemption).not.toHaveBeenCalled();
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
	});

	it("passes the recognized flag and authenticated actor to the audited command", async () => {
		mocks.getFeatureFlagRetentionState.mockResolvedValue({
			enabled: true,
			source: "override",
		});
		await expect(
			callHandler(setFeatureFlagCleanupExemptionProcedure, input),
		).resolves.toEqual({ doNotAutoRemove: true });
		expect(mocks.setFeatureFlagCleanupExemption).toHaveBeenCalledWith(
			input.key,
			input.exempt,
			admin.id,
		);
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
	});

	it("rejects an unregistered flag key before mutation or audit", async () => {
		mocks.getFeatureFlagRetentionState.mockResolvedValue({
			enabled: true,
			source: "override",
		});
		await expect(
			callHandler(setFeatureFlagCleanupExemptionProcedure, {
				...input,
				key: "EXAMPLE_UNKNOWN_FLAG",
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.setFeatureFlagCleanupExemption).not.toHaveBeenCalled();
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
	});
});

describe("admin.featureFlags.set", () => {
	it("leaves successful mutation auditing to the curated write paths", () => {
		expect(setFeatureFlagProcedure["~orpc"].meta).toMatchObject({
			auditActivity: "never",
		});
		expect(resetFeatureFlagProcedure["~orpc"].meta).toMatchObject({
			auditActivity: "never",
		});
	});

	it("requires a matching worker-value attestation before adopting", async () => {
		const input = {
			key: "NEWSLETTER_APPROVAL_CHAT",
			enabled: true,
			adoptInherited: true,
		};
		await expect(
			callHandler(setFeatureFlagProcedure, input),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			callHandler(setFeatureFlagProcedure, {
				...input,
				verifiedWorkerEnabled: false,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.adoptInheritedFlag).not.toHaveBeenCalled();
		expect(mocks.setFlagOverride).not.toHaveBeenCalled();
		mocks.adoptInheritedFlag.mockResolvedValueOnce(true);
		await expect(
			callHandler(setFeatureFlagProcedure, {
				...input,
				verifiedWorkerEnabled: true,
			}),
		).resolves.toEqual({ success: true, enabled: true });
		expect(mocks.adoptInheritedFlag).toHaveBeenCalledOnce();
	});

	it("adopts only through the insert-only audited command and reports conflicts", async () => {
		mocks.adoptInheritedFlag
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(false);
		const input = {
			key: "NEWSLETTER_APPROVAL_CHAT",
			enabled: true,
			adoptInherited: true,
			verifiedWorkerEnabled: true,
		};
		await expect(
			callHandler(setFeatureFlagProcedure, input),
		).resolves.toEqual({ success: true, enabled: true });
		expect(mocks.adoptInheritedFlag).toHaveBeenCalledWith(
			input.key,
			true,
			admin.id,
			true,
		);
		expect(mocks.setFlagOverride).not.toHaveBeenCalled();
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
		await expect(
			callHandler(setFeatureFlagProcedure, input),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	it("returns the configured threshold and revision in a warning", async () => {
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: true, source: "override" },
		]);
		mocks.getFeatureFlagRetentionState.mockResolvedValue({
			enabled: true,
			source: "override",
		});
		mocks.setFlagOverride.mockResolvedValueOnce({
			kind: "confirm",
			enabledSince: "2026-01-01T00:00:00.000Z",
			retentionDays: 90,
			policyRevision: 4,
		});
		await expect(
			callHandler(setFeatureFlagProcedure, {
				key: "PERSONAL_MEETINGS",
				enabled: false,
			}),
		).resolves.toMatchObject({
			success: false,
			retentionDays: 90,
			policyRevision: 4,
		});
	});
	it("returns a confirmation challenge before disabling a long-lived flag", async () => {
		const enabledSince = "2026-01-01T00:00:00.000Z";
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: true, source: "override" },
		]);
		mocks.getFeatureFlagRetentionState.mockResolvedValue({
			enabled: true,
			source: "override",
		});
		mocks.setFlagOverride.mockResolvedValueOnce({
			kind: "confirm",
			enabledSince,
		});

		await expect(
			callHandler(setFeatureFlagProcedure, {
				key: "PERSONAL_MEETINGS",
				enabled: false,
			}),
		).resolves.toEqual({
			success: false,
			enabled: true,
			confirmDisableSince: enabledSince,
		});
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
	});

	it("rejects a key that is not in the registry", async () => {
		// Deliberately configure getAllFlagsDetailed to resolve cleanly (as it
		// would in production) rather than leaving it unmocked. If the
		// `isFeatureFlagKey` guard were deleted, an unmocked call would return
		// `undefined`, and `.find` on `undefined` throws a TypeError that would
		// make a bare `.rejects.toThrow()` pass for the wrong reason. With the
		// mock configured, a missing guard lets the handler run to completion
		// (no throw at all), so both assertions below fail as intended —
		// verified by temporarily deleting the guard and re-running this test.
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: false, source: "default" },
		]);

		await expect(
			callHandler(setFeatureFlagProcedure, {
				key: "NOT_A_REAL_FLAG",
				enabled: true,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.setFlagOverride).not.toHaveBeenCalled();
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
	});

	it("writes the override and records a durable audit entry", async () => {
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: false, source: "default" },
		]);
		mocks.setFlagOverride.mockResolvedValue(undefined);
		mocks.recordAuditDurable.mockResolvedValue(undefined);

		await callHandler(setFeatureFlagProcedure, {
			key: "PERSONAL_MEETINGS",
			enabled: true,
		});

		expect(mocks.setFlagOverride).toHaveBeenCalledWith({
			key: "PERSONAL_MEETINGS",
			enabled: true,
			updatedBy: "user_admin",
		});
		// `AuditActor` has no `id` field (see RecordAuditInput in
		// packages/database/prisma/queries/audit-log.ts) — the actor's
		// identity is carried in `userId`, matching every other caller of
		// recordAudit/recordAuditDurable in the codebase (e.g.
		// backlog/cancel-pending-proposal.ts).
		expect(mocks.recordAuditDurable).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "featureFlag.updated",
				actor: expect.objectContaining({
					type: "user",
					userId: "user_admin",
				}),
				resource: expect.objectContaining({ id: "PERSONAL_MEETINGS" }),
			}),
		);
	});
});

describe("admin.featureFlags.reset", () => {
	it("rejects a key that is not in the registry", async () => {
		// Same guard-integrity setup as the set test: configure the read so a
		// deleted `isFeatureFlagKey` guard would let the handler run to
		// completion (no throw), failing both assertions as intended rather
		// than throwing a coincidental TypeError.
		mocks.getAllFlagsDetailed.mockResolvedValue([
			{ key: "PERSONAL_MEETINGS", enabled: false, source: "default" },
		]);

		await expect(
			callHandler(resetFeatureFlagProcedure, { key: "NOT_A_REAL_FLAG" }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.clearFlagOverride).not.toHaveBeenCalled();
		expect(mocks.recordAuditDurable).not.toHaveBeenCalled();
	});

	it("clears the override and records a durable reset audit entry", async () => {
		// getAllFlagsDetailed is called twice: before the clear (override/true)
		// and after (the re-resolved default/false). Return the before-state
		// first, then the after-state.
		mocks.getAllFlagsDetailed
			.mockResolvedValueOnce([
				{ key: "PERSONAL_MEETINGS", enabled: true, source: "override" },
			])
			.mockResolvedValueOnce([
				{ key: "PERSONAL_MEETINGS", enabled: false, source: "default" },
			]);
		mocks.clearFlagOverride.mockResolvedValue(undefined);
		mocks.recordAuditDurable.mockResolvedValue(undefined);

		const result = (await callHandler(resetFeatureFlagProcedure, {
			key: "PERSONAL_MEETINGS",
		})) as { success: boolean; enabled: boolean; source: string };

		// Returns the authoritative post-reset resolved value for the UI to
		// patch with (no refetch → no multi-replica flap).
		expect(result).toMatchObject({
			success: true,
			enabled: false,
			source: "default",
		});
		expect(mocks.clearFlagOverride).toHaveBeenCalledWith(
			"PERSONAL_MEETINGS",
		);
		expect(mocks.recordAuditDurable).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "featureFlag.reset",
				actor: expect.objectContaining({
					type: "user",
					userId: "user_admin",
				}),
				resource: expect.objectContaining({ id: "PERSONAL_MEETINGS" }),
				metadata: expect.objectContaining({
					previousValue: true,
					previousSource: "override",
					newValue: false,
					newSource: "default",
				}),
			}),
		);
	});
});

describe("admin.featureFlags.newDisabled and markReviewed", () => {
	const flag = {
		key: "PERSONAL_MEETINGS",
		label: "Personal meetings",
		description: "Example description",
		firstSeenAt: new Date("2026-12-01T00:00:00Z"),
	};

	it("returns the new disabled flags without changing any flag", async () => {
		mocks.getNewDisabledFeatureFlags.mockResolvedValue([flag]);

		await expect(
			callHandler(listNewDisabledFeatureFlagsProcedure, {}),
		).resolves.toEqual({ flags: [flag] });
		expect(mocks.setFlagOverride).not.toHaveBeenCalled();
		expect(mocks.clearFlagOverride).not.toHaveBeenCalled();
	});

	it("marks the given flags reviewed and records an audit entry", async () => {
		mocks.markNewFeatureFlagsReviewed.mockResolvedValue(1);

		await expect(
			callHandler(markNewFeatureFlagsReviewedProcedure, {
				keys: [flag.key],
			}),
		).resolves.toEqual({ reviewed: 1 });
		expect(mocks.markNewFeatureFlagsReviewed).toHaveBeenCalledWith(
			[flag.key],
			admin.id,
		);
		expect(mocks.recordAuditDurable).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "featureFlag.newFlagsReviewed",
				actor: { type: "user", userId: admin.id },
				metadata: { keys: [flag.key], reviewed: 1 },
			}),
		);
		expect(mocks.setFlagOverride).not.toHaveBeenCalled();
	});

	it("rejects a signed-in user without platform authority", async () => {
		mocks.getSession.mockResolvedValue({
			session: { activeOrganizationId: "example-org" },
			user: { id: "example-org-admin", role: "user" },
		});
		const context = { headers: new Headers() };
		await expect(
			call(listNewDisabledFeatureFlagsProcedure, {}, { context }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			call(
				markNewFeatureFlagsReviewedProcedure,
				{ keys: [flag.key] },
				{ context },
			),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.getNewDisabledFeatureFlags).not.toHaveBeenCalled();
		expect(mocks.markNewFeatureFlagsReviewed).not.toHaveBeenCalled();
	});
});
