/**
 * Tests for `getProjectProcedure` (`projects.get`) — Task 4a: `canPublish`
 * capability (Publishing Suite Phase 1A, Plan 3), and Task 3 (Stage 2+3,
 * Fizzy #1767): `canManageMembers` capability.
 *
 * `canPublish` must be derived via the SAME authoritative resolver
 * that `requireProjectPermission` uses for mutation authorization.
 * `canEditSettings` also follows that gate.
 *
 * `canManageMembers` must be definitionally identical to the write gate in
 * `setForProjectMember` (Stage 1): `hasProjectAccess(...) &&
 * hasPermission(effectivePermissions, PROJECT_MEMBERS_MANAGE)`. It is
 * computed explicitly here — an org-role grant of PROJECT_MEMBERS_MANAGE is
 * NOT enough on its own; the caller must also have actual project access
 * (ownership or an active membership).
 *
 * These tests exercise the REAL `resolveEffectiveProjectPermissions`
 * resolver and the REAL `@repo/permissions` role tables (only the DB layer
 * is mocked) so the ProjectMember-row-precedence claim is proven end-to-end,
 * not just asserted against a stub. This mirrors the "real enforcement"
 * technique in `packages/api/__tests__/publishing-suite-procedures.test.ts`.
 * `hasProjectAccess` itself is mocked directly (per test) since it is a
 * separate authorization primitive, not part of the permission-matrix
 * resolver.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, mocks } = vi.hoisted(() => {
	const handlers: Record<string, (...args: unknown[]) => unknown> = {};
	const mocks = {
		getProjectById: vi.fn(),
		getProjectRole: vi.fn(),
		hasProjectAccess: vi.fn(),
		canEditProject: vi.fn(),
		projectFindUnique: vi.fn(),
		projectMemberFindUnique: vi.fn(),
		memberFindFirst: vi.fn(),
		resolveAttachmentRetentionOverrides: vi.fn(),
		isFeatureEnabled: vi.fn(),
		isRoadmapRecommendationProviderAvailable: vi.fn(),
		findActivePmStorySync: vi.fn(),
		loggerWarn: vi.fn(),
	};
	return { handlers, mocks };
});

vi.mock("@repo/database", () => ({
	getProjectById: (...args: unknown[]) => mocks.getProjectById(...args),
	getProjectRole: (...args: unknown[]) => mocks.getProjectRole(...args),
	hasProjectAccess: (...args: unknown[]) => mocks.hasProjectAccess(...args),
	canEditProject: (...args: unknown[]) => mocks.canEditProject(...args),
	resolveAttachmentRetentionOverrides: (...args: unknown[]) =>
		mocks.resolveAttachmentRetentionOverrides(...args),
	isFeatureEnabled: (...args: unknown[]) => mocks.isFeatureEnabled(...args),
	db: {
		project: { findUnique: mocks.projectFindUnique },
		projectMember: { findUnique: mocks.projectMemberFindUnique },
		member: { findFirst: mocks.memberFindFirst },
	},
}));

vi.mock("../../lib/roadmap-recommendations/availability", () => ({
	isRoadmapRecommendationProviderAvailable: (...args: unknown[]) =>
		mocks.isRoadmapRecommendationProviderAvailable(...args),
}));

vi.mock("@repo/logs", () => ({
	logger: {
		warn: (...args: unknown[]) => mocks.loggerWarn(...args),
		info: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}));

vi.mock("../../lib/pm-story-sync-job", () => ({
	findActivePmStorySync: (...args: unknown[]) =>
		mocks.findActivePmStorySync(...args),
}));

// Deliberately NOT mocked: "../../../../lib/effective-project-permissions"
// (real resolver) and "@repo/permissions" (real hasPermission + role
// tables) — both run for real against the mocked DB layer above.

vi.mock("../../../../orpc/procedures", () => {
	const chainable: Record<string, unknown> = {};
	Object.assign(chainable, {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		output: () => chainable,
		handler: (fn: (...args: unknown[]) => unknown) => {
			handlers.get = fn;
			return { _handler: fn };
		},
	});
	return {
		tenantProtectedProcedure: chainable,
		requireProjectPermission: () => () => chainable,
		resolveOrganizationId: (
			explicit: string | null | undefined,
			session: { activeOrganizationId?: string | null },
		) => explicit ?? session?.activeOrganizationId ?? undefined,
		Permissions: {
			PROJECT_READ: "project:read",
			PROJECT_UPDATE: "project:update",
			PROJECT_SETTINGS_EDIT: "project:settings:edit",
			PROJECT_GOVERNANCE_MANAGE: "project:governance:manage",
			PUBLISHING_TOPIC_CREATE: "publishing-topic:create",
			PROJECT_MEMBERS_MANAGE: "project:members:manage",
		},
	};
});

// Importing the module registers its handler in `handlers`.
import "../get-project";

type GetProjectHandler = (args: {
	input: { id: string; organizationId?: string | null };
	context: { user: { id: string }; session: unknown };
}) => Promise<{ project: Record<string, unknown> }>;

const handler = handlers.get as GetProjectHandler;

const PROJECT_ID = "proj-1";
const ORG_ID = "org-A";
const USER_ID = "user-1";
const OWNER_ID = "user-owner";

const ctx = { user: { id: USER_ID }, session: {} };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getProjectById.mockResolvedValue({ id: PROJECT_ID, name: "Project" });
	mocks.getProjectRole.mockResolvedValue("EDITOR");
	// Per-test override for the canManageMembers cases below; defaulting to
	// `false` means a test that forgets to set it fails loudly instead of
	// silently passing.
	mocks.hasProjectAccess.mockResolvedValue(false);
	mocks.canEditProject.mockResolvedValue(false);
	// Total map with no override — the ordinary case for the capability tests
	// above, which must not start failing because the retention read exists.
	mocks.resolveAttachmentRetentionOverrides.mockResolvedValue(
		new Map([[PROJECT_ID, { days: null, settingChangedAt: null }]]),
	);
	mocks.isFeatureEnabled.mockResolvedValue(false);
	mocks.isRoadmapRecommendationProviderAvailable.mockResolvedValue(false);
	mocks.findActivePmStorySync.mockResolvedValue(null);
});

it("does not start dependent reads when project access is denied", async () => {
	mocks.getProjectById.mockResolvedValueOnce(null);
	await expect(
		handler({ input: { id: PROJECT_ID }, context: ctx }),
	).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(mocks.projectFindUnique).not.toHaveBeenCalled();
	expect(mocks.getProjectRole).not.toHaveBeenCalled();
	expect(mocks.resolveAttachmentRetentionOverrides).not.toHaveBeenCalled();
});

it("propagates permission resolution errors", async () => {
	mocks.projectFindUnique.mockRejectedValueOnce(new Error("lookup failed"));
	await expect(
		handler({ input: { id: PROJECT_ID }, context: ctx }),
	).rejects.toThrow("lookup failed");
});

it("checks access again on the next load, including organization deletion", async () => {
	mocks.projectMemberFindUnique.mockResolvedValue({
		role: "OWNER",
		acceptedAt: new Date(),
		expiresAt: null,
	});
	for (const deletedAt of [null, new Date()]) {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: USER_ID,
			organization: { deletedAt },
		});
		const { project } = await handler({
			input: { id: PROJECT_ID },
			context: ctx,
		});
		expect(project.canManageGovernance).toBe(deletedAt === null);
		expect(project.canEditSettings).toBe(deletedAt === null);
	}
	expect(mocks.projectFindUnique).toHaveBeenCalledTimes(2);
	expect(mocks.projectMemberFindUnique).toHaveBeenCalledTimes(2);
});

it.each([
	["VIEWER", false],
	["PROJECT_ADMIN", true],
])(
	"uses the active %s project role for an organization admin's settings controls",
	async (role, allowed) => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: USER_ID,
			organization: { deletedAt: null },
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role,
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });
		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});
		expect(result.project.canEditSettings).toBe(allowed);
		expect(result.project.canManageGovernance).toBe(false);
		expect(mocks.projectFindUnique).toHaveBeenCalledTimes(1);
		expect(mocks.projectMemberFindUnique).toHaveBeenCalledTimes(1);
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	},
);

describe("project time report permission", () => {
	it.each([
		["admin", true],
		["member", false],
	])(
		"uses the organization %s grant for a project creator without a project role",
		async (orgRole, allowed) => {
			const row = {
				id: PROJECT_ID,
				organizationId: ORG_ID,
				deletedAt: null,
				userId: USER_ID,
			};
			mocks.getProjectById.mockResolvedValue(row);
			mocks.projectFindUnique.mockResolvedValue(row);
			mocks.projectMemberFindUnique.mockResolvedValue(null);
			mocks.memberFindFirst.mockResolvedValue({ role: orgRole });
			mocks.hasProjectAccess.mockResolvedValue(true);
			const { project } = await handler({
				input: { id: PROJECT_ID, organizationId: ORG_ID },
				context: ctx,
			});
			expect(project.canViewTimeReport).toBe(allowed);
			expect(project.canRequestPeerTime).toBe(false);
		},
	);
	it.each([
		{ role: "PROJECT_ADMIN", visible: true, deleted: false, allowed: true },
		{ role: "OWNER", visible: true, deleted: false, allowed: true },
		{ role: "VIEWER", visible: true, deleted: false, allowed: false },
		{ role: "EDITOR", visible: true, deleted: false, allowed: false },
		{ role: null, visible: false, deleted: false, allowed: false },
		{ role: "PROJECT_ADMIN", visible: true, deleted: true, allowed: false },
	])(
		"checks role $role, visibility $visible, and deletion $deleted",
		async ({ role, visible, deleted, allowed }) => {
			mocks.getProjectById.mockResolvedValue({
				id: PROJECT_ID,
				organizationId: ORG_ID,
				deletedAt: deleted ? new Date() : null,
			});
			mocks.projectFindUnique.mockResolvedValue({
				id: PROJECT_ID,
				organizationId: ORG_ID,
				userId: OWNER_ID,
			});
			mocks.projectMemberFindUnique.mockResolvedValue(
				role ? { role, acceptedAt: new Date(), expiresAt: null } : null,
			);
			mocks.memberFindFirst.mockResolvedValue({ role: "admin" });
			mocks.hasProjectAccess.mockResolvedValue(visible);
			const { project } = await handler({
				input: { id: PROJECT_ID, organizationId: ORG_ID },
				context: ctx,
			});
			expect(project.canViewTimeReport).toBe(allowed);
		},
	);
});

describe("getProjectProcedure — canPublish capability", () => {
	it("an org Member granted PUBLISHING_TOPIC_CREATE via org role, with NO ProjectMember row, gets canPublish: true", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canPublish).toBe(true);
	});

	it("an org Member WITH a project-level VIEWER ProjectMember row gets canPublish: false (ProjectMember row takes precedence over the org grant)", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		// Path C (active ProjectMember) must short-circuit before the org-role
		// fallback is ever consulted — stub it to grant CREATE anyway so a
		// regression that fell through to org permissions would be caught as a
		// false positive instead of silently passing.
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canPublish).toBe(false);
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	});
});

describe("getProjectProcedure — coding-instructions capabilities", () => {
	it("grants edit and review to an invited project editor even when legacy userRole is null", async () => {
		mocks.getProjectRole.mockResolvedValue(null);
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project).toMatchObject({
			userRole: null,
			canEditInstructions: true,
			canReviewInstructions: true,
			// Removing every version is the project admin's, not the editor's.
			canDeleteInstructions: false,
		});
	});

	it("lets an invited project admin remove the coding instructions", async () => {
		mocks.getProjectRole.mockResolvedValue(null);
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "PROJECT_ADMIN",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project).toMatchObject({
			canEditInstructions: true,
			canDeleteInstructions: true,
		});
	});

	it("keeps an invited viewer read-only", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project).toMatchObject({
			canEditInstructions: false,
			canReviewInstructions: false,
		});
	});

	it("fails both capabilities closed when no effective project access resolves", async () => {
		mocks.projectFindUnique.mockResolvedValue(null);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project).toMatchObject({
			canEditInstructions: false,
			canReviewInstructions: false,
			canDeleteInstructions: false,
		});
	});
});

describe("getProjectProcedure — canManageMembers capability", () => {
	it("owner (personal project): hasProjectAccess true, effective permissions include PROJECT_MEMBERS_MANAGE -> true", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: null,
			userId: USER_ID,
		});
		mocks.hasProjectAccess.mockResolvedValue(true);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: null },
			context: ctx,
		});

		expect(result.project.canManageMembers).toBe(true);
		expect(mocks.hasProjectAccess).toHaveBeenCalledExactlyOnceWith(
			PROJECT_ID,
			USER_ID,
		);
	});

	it("project admin with an active ProjectMember row: hasProjectAccess true, perms include manage -> true", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "PROJECT_ADMIN",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.hasProjectAccess.mockResolvedValue(true);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canManageMembers).toBe(true);
	});

	it("editor with an active ProjectMember row: hasProjectAccess true, perms WITHOUT manage -> false", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.hasProjectAccess.mockResolvedValue(true);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canManageMembers).toBe(false);
	});

	it("org admin granted PROJECT_MEMBERS_MANAGE via org role but with NO project access -> false", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		// No active ProjectMember row — falls through to the org-role path,
		// which grants PROJECT_MEMBERS_MANAGE to org admins.
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });
		// The defense-in-depth access check fails — no ownership, no accepted
		// ProjectMember row, no guest grant.
		mocks.hasProjectAccess.mockResolvedValue(false);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canManageMembers).toBe(false);
	});

	it("removed org member with an active PROJECT_ADMIN ProjectMember row: guest access true, perms include manage -> true", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		// Active ProjectMember row is authoritative (Path C) and short-circuits
		// BEFORE the org-role lookup — the org membership having been revoked
		// (simulated by a null org-member row) must not matter.
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "PROJECT_ADMIN",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.memberFindFirst.mockResolvedValue(null);
		// hasProjectAccess grants this via its own guest path (accepted
		// ProjectMember row without an OrgMember row) — mocked directly here
		// since hasProjectAccess is a separate primitive from the permission
		// resolver under test.
		mocks.hasProjectAccess.mockResolvedValue(true);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canManageMembers).toBe(true);
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	});
});

describe("getProjectProcedure — canUpdateProject capability", () => {
	it("an org Member granted PROJECT_UPDATE via org role, with NO ProjectMember row, gets canUpdateProject: true", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canUpdateProject).toBe(true);
	});

	it("an org Member WITH a project-level VIEWER ProjectMember row gets canUpdateProject: false (ProjectMember row takes precedence over the org grant)", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.canUpdateProject).toBe(false);
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	});
});

describe("getProjectProcedure — canEditDocuments capability", () => {
	it("reports the document write check the collaboration room and the save enforce, whatever the project role", async () => {
		mocks.getProjectRole.mockResolvedValue(null);
		mocks.canEditProject.mockResolvedValue(true);

		const allowed = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(allowed.project.canEditDocuments).toBe(true);
		expect(mocks.canEditProject).toHaveBeenCalledWith(PROJECT_ID, USER_ID);

		mocks.getProjectRole.mockResolvedValue("EDITOR");
		mocks.canEditProject.mockResolvedValue(false);

		const refused = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(refused.project.canEditDocuments).toBe(false);
	});
});

describe("getProjectProcedure — effectiveAttachmentRetentionDays (Fizzy #1749)", () => {
	beforeEach(() => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });
	});

	it("resolves the server default when nothing is overridden", async () => {
		// The browser must never hold its own copy of the default — the number
		// the purge would actually apply is resolved here, server-side.
		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.effectiveAttachmentRetentionDays).toBe(90);
		expect(
			mocks.resolveAttachmentRetentionOverrides,
		).toHaveBeenCalledExactlyOnceWith([PROJECT_ID]);
	});

	it("returns the cascade's resolved override when one is configured", async () => {
		mocks.resolveAttachmentRetentionOverrides.mockResolvedValue(
			new Map([
				[PROJECT_ID, { days: 365, settingChangedAt: new Date() }],
			]),
		);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.effectiveAttachmentRetentionDays).toBe(365);
	});

	it("falls back to the default for a stored value outside the usable range", async () => {
		// A CHECK constraint makes this unrepresentable through the API, but a
		// seed/restore/psql write is not bound by it — and the purge would treat
		// such a row as the server default, so the UI must agree rather than
		// display a window nobody actually has.
		mocks.resolveAttachmentRetentionOverrides.mockResolvedValue(
			new Map([[PROJECT_ID, { days: 5, settingChangedAt: null }]]),
		);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.effectiveAttachmentRetentionDays).toBe(90);
	});

	it("falls back to the default when the project is absent from the resolver map", async () => {
		mocks.resolveAttachmentRetentionOverrides.mockResolvedValue(new Map());

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.effectiveAttachmentRetentionDays).toBe(90);
	});
});

describe("getProjectProcedure — roadmap block", () => {
	const activeSync = {
		workflowId: "story-sync-proj-1-1700000000000",
		direction: "pull",
		startedAt: new Date("2026-09-23T12:00:00.000Z"),
	};

	beforeEach(() => {
		mocks.getProjectById.mockResolvedValue({
			id: PROJECT_ID,
			name: "Project",
			organizationId: ORG_ID,
		});
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.findActivePmStorySync.mockResolvedValue(activeSync);
	});

	it("an org Member without a ProjectMember row can update and create stories, and sees the running sync", async () => {
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.roadmap).toMatchObject({
			canUpdateStories: true,
			canCreateStories: true,
			activePmSync: activeSync,
		});
		expect(mocks.findActivePmStorySync).toHaveBeenCalledWith(PROJECT_ID);
	});

	it("still loads the project, with no sync to poll, when the active-sync read fails", async () => {
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });
		mocks.findActivePmStorySync.mockRejectedValue(
			new Error("connection reset"),
		);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.roadmap).toMatchObject({
			canUpdateStories: true,
			activePmSync: null,
		});
		expect(mocks.loggerWarn).toHaveBeenCalledWith(
			"[getProject] Active PM sync read failed",
			{ projectId: PROJECT_ID, error: "connection reset" },
		);
	});

	it("a project VIEWER can neither update nor create stories, and gets no sync to poll", async () => {
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.roadmap).toMatchObject({
			canUpdateStories: false,
			canCreateStories: false,
			activePmSync: null,
		});
	});

	it("resolves both Roadmap flags with the project's organization, not the session's", async () => {
		mocks.isFeatureEnabled.mockImplementation(
			async (flag: string) => flag === "ROADMAP_RECOMMENDATIONS",
		);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: "org-session" },
			context: ctx,
		});

		expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
			"ROADMAP_RECOMMENDATIONS",
			ORG_ID,
		);
		expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
			"AI_RECOMMENDED_LIFECYCLE",
			ORG_ID,
		);
		expect(result.project.roadmap).toMatchObject({
			recommendationsEnabled: true,
			aiRecommendedLifecycleEnabled: false,
		});
	});

	it("carries the AI-recommended lifecycle flag", async () => {
		mocks.isFeatureEnabled.mockImplementation(
			async (flag: string) => flag === "AI_RECOMMENDED_LIFECYCLE",
		);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.roadmap).toMatchObject({
			recommendationsEnabled: false,
			aiRecommendedLifecycleEnabled: true,
		});
	});

	it("asks the provider seam with the project and its organization", async () => {
		mocks.isRoadmapRecommendationProviderAvailable.mockResolvedValue(true);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(
			mocks.isRoadmapRecommendationProviderAvailable,
		).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
			organizationId: ORG_ID,
		});
		expect(result.project.roadmap).toMatchObject({
			providerAvailable: true,
		});
	});

	it("returns exactly the agreed roadmap keys", async () => {
		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(
			Object.keys(
				result.project.roadmap as Record<string, unknown>,
			).sort(),
		).toEqual([
			"activePmSync",
			"aiRecommendedLifecycleEnabled",
			"canCreateStories",
			"canUpdateStories",
			"providerAvailable",
			"recommendationsEnabled",
		]);
	});
});

describe("getProjectProcedure — Overview refresh flag (Fizzy #2188)", () => {
	it("resolves the flag with the project's organization, not the session's", async () => {
		mocks.getProjectById.mockResolvedValue({
			id: PROJECT_ID,
			name: "Project",
			organizationId: ORG_ID,
		});
		mocks.isFeatureEnabled.mockImplementation(
			async (flag: string, organizationId?: string) =>
				flag === "PROJECT_OVERVIEW_REFRESH" &&
				organizationId === ORG_ID,
		);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: "org-session" },
			context: ctx,
		});

		expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			ORG_ID,
		);
		expect(result.project.overviewRefreshEnabled).toBe(true);
	});

	it("reports the feature off when the flag is off for the project's organization", async () => {
		mocks.getProjectById.mockResolvedValue({
			id: PROJECT_ID,
			name: "Project",
			organizationId: ORG_ID,
		});
		mocks.isFeatureEnabled.mockResolvedValue(false);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: ORG_ID },
			context: ctx,
		});

		expect(result.project.overviewRefreshEnabled).toBe(false);
	});

	it("reports the feature off for a project with no organization without reading the flag", async () => {
		mocks.getProjectById.mockResolvedValue({
			id: PROJECT_ID,
			name: "Project",
			organizationId: null,
		});
		mocks.isFeatureEnabled.mockResolvedValue(true);

		const result = await handler({
			input: { id: PROJECT_ID, organizationId: null },
			context: ctx,
		});

		expect(result.project.overviewRefreshEnabled).toBe(false);
		expect(mocks.isFeatureEnabled).not.toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			expect.anything(),
		);
	});
});
