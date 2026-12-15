/**
 * Regression tests for the `requireProjectPermission` middleware.
 *
 * Pin three behaviors:
 *  1. An active `ProjectMember` row is authoritative for the project — an
 *     org admin demoted to Viewer on a specific project is actually
 *     restricted (no Path-B override).
 *  2. Denials never fall through to `grantProjectAccess` — a request that
 *     fails the role check must not seed tenant context for downstream
 *     queries, even under `RBAC_DRY_RUN=true` where the deny helper only
 *     logs.
 *  3. Pending (`acceptedAt: null`) or expired rows are treated as absent
 *     and fall through to the org-role path — they must not restrict.
 *  4. The org-role path admits only a caller who can open the project — its
 *     creator. Any other organization member, admins included, is answered
 *     NOT_FOUND: a caller who cannot read a project must not change it.
 */

import { formatWithOptions } from "node:util";
import { ORPCError } from "@orpc/server";
import { type Permission, Permissions } from "@repo/permissions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORG_TWO_FACTOR_REQUIRED_ERROR_CODE } from "../lib/org-mfa-gate";

const grantSpy = vi.fn();
const mocks = vi.hoisted(() => ({
	projectFindUnique: vi.fn(),
	memberFindFirst: vi.fn(),
	memberFindUnique: vi.fn(),
	projectMemberFindUnique: vi.fn(),
	userFindUnique: vi.fn(),
	getOrganizationMembership: vi.fn(),
	warn: vi.fn(),
}));

vi.mock("@repo/logs", () => ({
	logger: {
		warn: mocks.warn,
		info: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}));

vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: mocks.projectFindUnique },
		member: {
			findFirst: mocks.memberFindFirst,
			findUnique: mocks.memberFindUnique,
		},
		projectMember: { findUnique: mocks.projectMemberFindUnique },
		user: { findUnique: mocks.userFindUnique },
	},
	grantProjectAccess: (projectId: string, organizationId: string | null) =>
		grantSpy(projectId, organizationId),
	getOrganizationMembership: mocks.getOrganizationMembership,
	getTenantContext: vi.fn(() => ({ effectiveWriteOrgId: undefined })),
}));

async function loadMiddleware() {
	const mod = await import("../orpc/middleware/require-permission");
	return mod.requireProjectPermission;
}

const PROJECT_ID = "proj-1";
const ORG_ID = "org-A";
const OWNER_ID = "user-owner";
const GUEST_ID = "user-guest";
const ORG_ADMIN_ID = "user-org-admin";

type Ctx = {
	user: { id: string; twoFactorEnabled?: boolean | null };
	session?: { impersonatedBy?: string | null };
	tenantContext: {
		userId: string;
		type: "organization" | "personal" | "none";
		organizationId: string | null;
	};
	activeOrganizationRole: string | null;
	allowedProjectIds: string[];
};

function makeCtx(userId: string, overrides: Partial<Ctx> = {}): Ctx {
	return {
		user: { id: userId },
		tenantContext: {
			userId,
			type: "organization",
			organizationId: ORG_ID,
		},
		activeOrganizationRole: null,
		allowedProjectIds: [],
		...overrides,
	};
}

// oRPC returns the tagged middleware as a callable — invoke it directly with
// ({ context, next }, input). No fallback path; this is the shape in the
// current version.
async function invokeMw(mw: unknown, ctx: Ctx, input: unknown) {
	const next = vi.fn().mockResolvedValue({ output: "ok" });
	await (
		mw as (
			arg: { context: Ctx; next: typeof next },
			input: unknown,
		) => Promise<unknown>
	)({ context: ctx, next }, input);
	return { next };
}

beforeEach(() => {
	mocks.projectFindUnique.mockReset();
	mocks.memberFindFirst.mockReset();
	mocks.projectMemberFindUnique.mockReset();
	mocks.memberFindUnique.mockReset();
	mocks.getOrganizationMembership.mockReset();
	mocks.userFindUnique.mockReset();
	mocks.warn.mockReset();
	grantSpy.mockReset();
});

describe("requireProjectPermission — project role overrides org role", () => {
	it("external guest demoted Editor→Viewer is denied PROJECT_UPDATE", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.memberFindFirst.mockResolvedValue(null);
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		await expect(
			invokeMw(mw, makeCtx(GUEST_ID), { projectId: PROJECT_ID }),
		).rejects.toThrow(/FORBIDDEN|Missing required permission/);
		expect(grantSpy).not.toHaveBeenCalled();
		// Pin the ordering invariant: active ProjectMember short-circuits
		// before Path C (org role) is ever consulted.
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	});

	it("project Viewer who is ALSO an org admin is denied PROJECT_UPDATE (Path-B override removed)", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		await expect(
			invokeMw(
				mw,
				makeCtx(ORG_ADMIN_ID, { activeOrganizationRole: "admin" }),
				{ projectId: PROJECT_ID },
			),
		).rejects.toThrow(/FORBIDDEN|Missing required permission/);
		expect(grantSpy).not.toHaveBeenCalled();
		// The load-bearing invariant of this fix: an active ProjectMember
		// row takes precedence over org role — Path C (org role) is never
		// consulted for this caller.
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	});

	it("org admin who created the project, with NO ProjectMember row, is granted through the org role (the bootstrap)", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: ORG_ADMIN_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const { next } = await invokeMw(
			mw,
			makeCtx(ORG_ADMIN_ID, { activeOrganizationRole: "admin" }),
			{ projectId: PROJECT_ID },
		);
		expect(next).toHaveBeenCalled();
		// Org-role grants via Path C do NOT need grantProjectAccess — org
		// members are already covered by tenant-db's org filter.
		expect(grantSpy).not.toHaveBeenCalled();
	});

	it("org admin with NO ProjectMember row on a project they did not create is answered NOT_FOUND", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		// The project list and page do not admit this caller, so neither
		// does a write: NOT_FOUND, as for a project they have no tie to.
		await expect(
			invokeMw(
				mw,
				makeCtx(ORG_ADMIN_ID, { activeOrganizationRole: "admin" }),
				{ projectId: PROJECT_ID },
			),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(grantSpy).not.toHaveBeenCalled();
	});

	it("active project Editor is granted and grantProjectAccess is seeded", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.memberFindFirst.mockResolvedValue(null);
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const { next } = await invokeMw(mw, makeCtx(GUEST_ID), {
			projectId: PROJECT_ID,
		});
		expect(next).toHaveBeenCalled();
		expect(grantSpy).toHaveBeenCalledWith(PROJECT_ID, ORG_ID);
		// Active ProjectMember grants skip the Path-C org-role query.
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	});

	/**
	 * The two cases below are a PERSONAL project reached by someone who is not
	 * its owner. They were missing: every existing member case here is an
	 * org-owned project, and the only personal case is the owner.
	 *
	 * That gap is what let the newsletter and daily-brief handlers re-scope
	 * their own project lookup to `userId: context.user.id` — which in personal
	 * context means OWNER — and reject an accepted member the middleware had
	 * just admitted. Those handlers no longer re-check, so this middleware is
	 * now the only thing standing between a stranger and the project. Pin both
	 * halves: the member gets in, the stranger does not.
	 */
	it("personal project, accepted non-owner member is granted and seeds a null-org access grant", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: null,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_SETTINGS_READ);

		const { next } = await invokeMw(
			mw,
			makeCtx(GUEST_ID, {
				tenantContext: {
					userId: GUEST_ID,
					type: "personal",
					organizationId: null,
				},
			}),
			{ projectId: PROJECT_ID },
		);

		expect(next).toHaveBeenCalled();
		// Null org, because the project is personal — the grant carries the
		// PROJECT's tenant, not the caller's.
		expect(grantSpy).toHaveBeenCalledWith(PROJECT_ID, null);
		// A personal project has no host org, so Path C must not be attempted.
		expect(mocks.memberFindFirst).not.toHaveBeenCalled();
	});

	it("personal project, caller with no membership at all is answered NOT_FOUND and seeds nothing", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: null,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_SETTINGS_READ);

		// Not FORBIDDEN: a caller with no tie to the project must not learn
		// that it exists (Fizzy #2639). See the existence-oracle block below.
		await expect(
			invokeMw(
				mw,
				makeCtx(GUEST_ID, {
					tenantContext: {
						userId: GUEST_ID,
						type: "personal",
						organizationId: null,
					},
				}),
				{ projectId: PROJECT_ID },
			),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(grantSpy).not.toHaveBeenCalled();
	});

	it("personal-project owner passes unconditionally — even a permission NOT in the OWNER project set", async () => {
		// Personal project: no org, project.userId === caller. The pre-refactor
		// Path A granted an owner ANY project permission via an unconditional
		// next(). AGENT_CREATE is deliberately NOT in OWNER_PROJECT_PERMISSIONS,
		// so a permission-set check would deny it — this pins the unconditional
		// owner bypass.
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: null,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.AGENT_CREATE);

		const { next } = await invokeMw(
			mw,
			makeCtx(OWNER_ID, {
				tenantContext: {
					userId: OWNER_ID,
					type: "personal",
					organizationId: null,
				},
			}),
			{ projectId: PROJECT_ID },
		);
		expect(next).toHaveBeenCalled();
		// Owner bypass is not a ProjectMember grant — no tenant carve-out seeded.
		expect(grantSpy).not.toHaveBeenCalled();
	});

	// The two fall-through cases below use the project's creator: only the
	// creator can open a project through the org-role path.
	it("expired ProjectMember is treated as absent — falls back to Path C", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: ORG_ADMIN_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: new Date(Date.now() - 1_000_000),
		});
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const { next } = await invokeMw(
			mw,
			makeCtx(ORG_ADMIN_ID, { activeOrganizationRole: "admin" }),
			{ projectId: PROJECT_ID },
		);
		expect(next).toHaveBeenCalled();
	});

	it("pending (acceptedAt: null) ProjectMember is treated as absent — falls back to Path C", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: ORG_ADMIN_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: null,
			expiresAt: null,
		});
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const { next } = await invokeMw(
			mw,
			makeCtx(ORG_ADMIN_ID, { activeOrganizationRole: "admin" }),
			{ projectId: PROJECT_ID },
		);
		expect(next).toHaveBeenCalled();
		// Pending-but-not-accepted doesn't trigger grantProjectAccess either
		// — the user is granted via their org role, not via ProjectMember.
		expect(grantSpy).not.toHaveBeenCalled();
	});
});

/**
 * The gate must not be an existence oracle across tenants (Fizzy #2639).
 *
 * An authenticated caller with no tie to a project — not its owner, no active
 * ProjectMember row, not a member of its host organization — hears exactly
 * what an id that names no project gets: the same code AND the same message.
 * FORBIDDEN is reserved for a caller the resolver ties to the project, who
 * already knows it exists. The v1 API-key routes apply the same rule in their
 * own project resolution (`modules/v1/instructions.ts`, and `hasProjectAccess`
 * in the others); this pins the oRPC gate.
 */
describe("requireProjectPermission — invisible and nonexistent projects are indistinguishable", () => {
	async function rejectionFor(
		setup: () => void,
		permission: Permission = Permissions.PROJECT_SETTINGS_READ,
	): Promise<{ code: string; message: string }> {
		setup();
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(permission);
		try {
			await invokeMw(mw, makeCtx(GUEST_ID), { projectId: PROJECT_ID });
		} catch (error) {
			const { code, message } = error as {
				code: string;
				message: string;
			};
			return { code, message };
		}
		throw new Error("expected the middleware to reject");
	}

	function nonexistentProject() {
		mocks.projectFindUnique.mockResolvedValue(null);
		mocks.projectMemberFindUnique.mockResolvedValue(null);
	}

	function orgProjectWithOutsiderCaller() {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue(null);
	}

	it("an existing project in an organization the caller does not belong to gets the nonexistent-project answer", async () => {
		const missing = await rejectionFor(nonexistentProject);
		const invisible = await rejectionFor(orgProjectWithOutsiderCaller);

		expect(missing.code).toBe("NOT_FOUND");
		expect(invisible).toEqual(missing);
		expect(grantSpy).not.toHaveBeenCalled();
	});

	it("a pending invitee with no org membership is still an outsider", async () => {
		const missing = await rejectionFor(nonexistentProject);
		const pending = await rejectionFor(() => {
			mocks.projectFindUnique.mockResolvedValue({
				id: PROJECT_ID,
				organizationId: ORG_ID,
				userId: OWNER_ID,
			});
			mocks.projectMemberFindUnique.mockResolvedValue({
				role: "EDITOR",
				acceptedAt: null,
				expiresAt: null,
			});
			mocks.memberFindFirst.mockResolvedValue(null);
		});

		expect(pending).toEqual(missing);
	});

	it("an org member who can open the project and whose role lacks the permission still hears FORBIDDEN — they already know the project exists", async () => {
		const denied = await rejectionFor(() => {
			mocks.projectFindUnique.mockResolvedValue({
				id: PROJECT_ID,
				organizationId: ORG_ID,
				userId: GUEST_ID,
			});
			mocks.projectMemberFindUnique.mockResolvedValue(null);
			mocks.memberFindFirst.mockResolvedValue({ role: "member" });
		}, Permissions.PROJECT_DELETE);

		expect(denied.code).toBe("FORBIDDEN");
		expect(denied.message).toContain("Missing required permission");
	});

	for (const role of ["member", "admin", "owner"]) {
		it(`an org ${role} who cannot open the project gets the nonexistent-project answer, even for a permission the role grants`, async () => {
			const missing = await rejectionFor(
				nonexistentProject,
				Permissions.STORY_UPDATE,
			);
			const unreachable = await rejectionFor(() => {
				mocks.projectFindUnique.mockResolvedValue({
					id: PROJECT_ID,
					organizationId: ORG_ID,
					userId: OWNER_ID,
				});
				mocks.projectMemberFindUnique.mockResolvedValue(null);
				mocks.memberFindFirst.mockResolvedValue({ role });
			}, Permissions.STORY_UPDATE);

			expect(unreachable).toEqual(missing);
			expect(grantSpy).not.toHaveBeenCalled();
		});
	}
});

/**
 * `assertProjectPermission` is the same decision, called from a handler. The
 * reports module opts out of the reach refusal because it applies its own,
 * wider rule right after: an organization admin inherits Project Editor on
 * every project's reports.
 */
describe("assertProjectPermission — the reach refusal and its opt-out", () => {
	async function loadAssert() {
		const mod = await import("../orpc/middleware/require-permission");
		return mod.assertProjectPermission;
	}

	beforeEach(() => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });
	});

	it("refuses an org admin who cannot open the project by default", async () => {
		const assertProjectPermission = await loadAssert();

		await expect(
			assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.REPORT_READ,
			),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("admits them, in the project's organization, when the caller opts in", async () => {
		const assertProjectPermission = await loadAssert();

		await expect(
			assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.REPORT_READ,
				undefined,
				{ admitUnreachableOrganizationMember: true },
			),
		).resolves.toEqual({ projectId: PROJECT_ID, organizationId: ORG_ID });
	});

	it("the opt-in does not admit a caller with no tie to the project", async () => {
		mocks.memberFindFirst.mockResolvedValue(null);
		const assertProjectPermission = await loadAssert();

		await expect(
			assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.REPORT_READ,
				undefined,
				{ admitUnreachableOrganizationMember: true },
			),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("requireProjectPermission — RBAC_DRY_RUN security property", () => {
	beforeEach(() => {
		vi.stubEnv("RBAC_DRY_RUN", "true");
		vi.resetModules();
	});
	afterEach(() => {
		// Vitest v4 reuses worker threads across files; without this, the
		// stubbed env leaks to any subsequent test file that imports
		// require-permission.ts with a fresh module graph.
		vi.unstubAllEnvs();
	});

	it("an outsider is still answered NOT_FOUND — existence is not a permission decision and is never downgraded", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue(null);
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		await expect(
			invokeMw(mw, makeCtx(GUEST_ID), { projectId: PROJECT_ID }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(warnSpy).not.toHaveBeenCalled();
		expect(grantSpy).not.toHaveBeenCalled();

		warnSpy.mockRestore();
	});

	it("an org member who cannot open the project is still answered NOT_FOUND — reach is not downgraded either", async () => {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "member" });
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.STORY_UPDATE);

		await expect(
			invokeMw(mw, makeCtx(GUEST_ID), { projectId: PROJECT_ID }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(warnSpy).not.toHaveBeenCalled();

		warnSpy.mockRestore();
	});

	it("demoted viewer: denial is logged, request continues, but grantProjectAccess is NOT called", async () => {
		const userId = "guest\r\nFORGED\u001b[31m";
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
		});
		mocks.memberFindFirst.mockResolvedValue(null);
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "VIEWER",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const { next } = await invokeMw(mw, makeCtx(userId), {
			projectId: PROJECT_ID,
		});
		// Under dry-run, the deny helper logs and returns — next() runs.
		expect(next).toHaveBeenCalled();
		expect(warnSpy).toHaveBeenCalled();
		const logArgs = warnSpy.mock.calls[0];
		expect(logArgs[0]).toBe("[RBAC dry-run] Permission denied");
		expect(logArgs[1]).toMatchObject({
			userId,
			permission: Permissions.PROJECT_UPDATE,
		});
		const rendered = formatWithOptions(
			{ breakLength: Number.POSITIVE_INFINITY },
			...logArgs,
		);
		expect(rendered).not.toContain("\r");
		expect(rendered).not.toContain("\n");
		expect(rendered).not.toContain("\u001b");
		// The load-bearing security property: no tenant-context grant for a
		// denied caller, even when enforcement is off.
		expect(grantSpy).not.toHaveBeenCalled();

		warnSpy.mockRestore();
	});
});

/**
 * The org-MFA gate against the PROJECT's host organization (SOC 2 CC6.1,
 * AUTH-1). The tenant middleware gates the session org; this gate reads
 * the flag the project resolver folded into its project query, so a caller
 * whose session org differs from the project's host org is evaluated
 * against the HOST. Project-member guests are exempt.
 */
describe("org-MFA gate — the project's organization", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	async function invokeWithPath(mw: unknown, ctx: Ctx, input: unknown) {
		const next = vi.fn().mockResolvedValue({ output: "ok" });
		await (
			mw as (
				arg: {
					context: Ctx;
					next: typeof next;
					path: readonly string[];
				},
				input: unknown,
			) => Promise<unknown>
		)({ context: ctx, next, path: ["projects", "update"] }, input);
		return next;
	}

	function creatorInRequiringOrg(requireTwoFactor = true) {
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: ORG_ADMIN_ID,
			organization: { deletedAt: null, requireTwoFactor },
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		mocks.memberFindFirst.mockResolvedValue({ role: "admin" });
	}

	function ctxNo2fa(overrides: Partial<Ctx> = {}): Ctx {
		return makeCtx(ORG_ADMIN_ID, {
			user: { id: ORG_ADMIN_ID, twoFactorEnabled: false },
			...overrides,
		});
	}

	it("observe: a caller without 2FA on a project in a requiring org is allowed and recorded", async () => {
		vi.stubEnv("ORG_MFA_MODE", "observe");
		creatorInRequiringOrg();
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = await invokeWithPath(mw, ctxNo2fa(), {
			projectId: PROJECT_ID,
		});

		expect(next).toHaveBeenCalledTimes(1);
		expect(mocks.warn).toHaveBeenCalledTimes(1);
		expect(mocks.warn.mock.calls[0]?.[1]).toEqual({
			userId: ORG_ADMIN_ID,
			organizationId: ORG_ID,
			procedurePath: "projects.update",
			mode: "observe",
		});
		// The session user was supplied, so no fallback user lookup ran.
		expect(mocks.userFindUnique).not.toHaveBeenCalled();
	});

	it("enforce: refused with ORG_TWO_FACTOR_REQUIRED, next() never runs and no grant is seeded", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg();
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = vi.fn().mockResolvedValue({ output: "ok" });
		let error: unknown;
		try {
			await (
				mw as (
					arg: {
						context: Ctx;
						next: typeof next;
						path: readonly string[];
					},
					input: unknown,
				) => Promise<unknown>
			)(
				{
					context: ctxNo2fa(),
					next,
					path: ["projects", "update"],
				},
				{ projectId: PROJECT_ID },
			);
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(ORPCError);
		expect((error as ORPCError<string, unknown>).code).toBe("FORBIDDEN");
		expect(
			(error as ORPCError<string, { errorCode?: string }>).data,
		).toEqual({ errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE });
		expect(next).not.toHaveBeenCalled();
		expect(grantSpy).not.toHaveBeenCalled();
	});

	it("enforce: a caller WITH 2FA passes", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg();
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = await invokeWithPath(
			mw,
			makeCtx(ORG_ADMIN_ID, {
				user: { id: ORG_ADMIN_ID, twoFactorEnabled: true },
			}),
			{ projectId: PROJECT_ID },
		);

		expect(next).toHaveBeenCalledTimes(1);
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("enforce: a host org that does not require 2FA passes a caller without it", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg(false);
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = await invokeWithPath(mw, ctxNo2fa(), {
			projectId: PROJECT_ID,
		});

		expect(next).toHaveBeenCalledTimes(1);
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("enforce: an active project-member guest is exempt (governed by the project, not host-org membership)", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
			organization: { deletedAt: null, requireTwoFactor: true },
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		// A true guest holds no membership row in the host org.
		mocks.memberFindUnique.mockResolvedValue(null);
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = await invokeWithPath(
			mw,
			makeCtx(GUEST_ID, {
				user: { id: GUEST_ID, twoFactorEnabled: false },
			}),
			{ projectId: PROJECT_ID },
		);

		expect(next).toHaveBeenCalledTimes(1);
		// The guest grant still seeds, exactly as before the gate.
		expect(grantSpy).toHaveBeenCalledWith(PROJECT_ID, ORG_ID);
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	/**
	 * Hybrid caller: an org MEMBER who also holds a ProjectMember row.
	 * The resolver reports source "project-member" for them (its precedence
	 * never consults org membership on that path), but the layout's guest
	 * definition is `!orgMembership && projectMembership` — a member is a
	 * member, and the host org's MFA policy applies to them.
	 */
	it("enforce: an org member who also holds a ProjectMember row is NOT exempt — blocked without 2FA", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
			organization: { deletedAt: null, requireTwoFactor: true },
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		// The hybrid fact: a membership row in the host org exists.
		mocks.memberFindUnique.mockResolvedValue({ id: "member-1" });
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = vi.fn().mockResolvedValue({ output: "ok" });
		let error: unknown;
		try {
			await (
				mw as (
					arg: {
						context: Ctx;
						next: typeof next;
						path: readonly string[];
					},
					input: unknown,
				) => Promise<unknown>
			)(
				{
					context: makeCtx(ORG_ADMIN_ID, {
						user: { id: ORG_ADMIN_ID, twoFactorEnabled: false },
					}),
					next,
					path: ["projects", "update"],
				},
				{ projectId: PROJECT_ID },
			);
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(ORPCError);
		expect(
			(error as ORPCError<string, { errorCode?: string }>).data,
		).toEqual({ errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE });
		expect(next).not.toHaveBeenCalled();
		// Blocked before the guest grant seeds.
		expect(grantSpy).not.toHaveBeenCalled();
		// The membership classification lookup ran exactly once, narrowly.
		expect(mocks.memberFindUnique).toHaveBeenCalledTimes(1);
		expect(mocks.memberFindUnique).toHaveBeenCalledWith({
			where: {
				organizationId_userId: {
					organizationId: ORG_ID,
					userId: ORG_ADMIN_ID,
				},
			},
			select: { id: true },
		});
	});

	it("observe: the same hybrid caller is allowed, recorded, and still seeds the guest grant", async () => {
		vi.stubEnv("ORG_MFA_MODE", "observe");
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
			organization: { deletedAt: null, requireTwoFactor: true },
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.memberFindUnique.mockResolvedValue({ id: "member-1" });
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = await invokeWithPath(
			mw,
			makeCtx(ORG_ADMIN_ID, {
				user: { id: ORG_ADMIN_ID, twoFactorEnabled: false },
			}),
			{ projectId: PROJECT_ID },
		);

		expect(next).toHaveBeenCalledTimes(1);
		expect(grantSpy).toHaveBeenCalledWith(PROJECT_ID, ORG_ID);
		expect(mocks.warn).toHaveBeenCalledTimes(1);
		expect(mocks.warn.mock.calls[0]?.[1]).toEqual({
			userId: ORG_ADMIN_ID,
			organizationId: ORG_ID,
			procedurePath: "projects.update",
			mode: "observe",
		});
	});

	it("enforce: an impersonated session is exempt", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg();
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = await invokeWithPath(
			mw,
			ctxNo2fa({ session: { impersonatedBy: "admin-1" } }),
			{ projectId: PROJECT_ID },
		);

		expect(next).toHaveBeenCalledTimes(1);
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("enforce: a personal project (no host org) passes", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: null,
			userId: OWNER_ID,
		});
		mocks.projectMemberFindUnique.mockResolvedValue(null);
		const requireProjectPermission = await loadMiddleware();
		const mw = requireProjectPermission(Permissions.PROJECT_UPDATE);

		const next = await invokeWithPath(
			mw,
			makeCtx(OWNER_ID, {
				user: { id: OWNER_ID, twoFactorEnabled: false },
				tenantContext: {
					userId: OWNER_ID,
					type: "personal",
					organizationId: null,
				},
			}),
			{ projectId: PROJECT_ID },
		);

		expect(next).toHaveBeenCalledTimes(1);
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("assertProjectPermission without a supplied session user resolves the flag from the user row (enforce blocks)", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg();
		mocks.userFindUnique.mockResolvedValue({ twoFactorEnabled: false });
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.PROJECT_UPDATE,
			),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
			data: { errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE },
		});
		expect(mocks.userFindUnique).toHaveBeenCalledWith({
			where: { id: ORG_ADMIN_ID },
			select: { twoFactorEnabled: true },
		});
	});

	it("assertProjectPermission without a supplied session user passes when the user row shows 2FA", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg();
		mocks.userFindUnique.mockResolvedValue({ twoFactorEnabled: true });
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.PROJECT_UPDATE,
			),
		).resolves.toEqual({ projectId: PROJECT_ID, organizationId: ORG_ID });
	});

	it("assertProjectPermission with a supplied session user does not consult the user row", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg();
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.PROJECT_UPDATE,
				{ user: { twoFactorEnabled: false } },
			),
		).rejects.toMatchObject({
			data: { errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE },
		});
		expect(mocks.userFindUnique).not.toHaveBeenCalled();
	});

	it("the fallback user lookup propagates its failure in enforce — fail closed", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		creatorInRequiringOrg();
		mocks.userFindUnique.mockRejectedValue(new Error("db down"));
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.PROJECT_UPDATE,
			),
		).rejects.toThrow("db down");
	});

	it("the fallback user lookup failing in OBSERVE resolves as today (no gate outcome known) and records it", async () => {
		vi.stubEnv("ORG_MFA_MODE", "observe");
		creatorInRequiringOrg();
		mocks.userFindUnique.mockRejectedValue(new Error("db down"));
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.PROJECT_UPDATE,
			),
		).resolves.toEqual({ projectId: PROJECT_ID, organizationId: ORG_ID });
		expect(mocks.warn).toHaveBeenCalledWith(
			"organization.two_factor_lookup_failed",
			{
				userId: ORG_ADMIN_ID,
				organizationId: ORG_ID,
				mode: "observe",
			},
		);
	});

	it("the hybrid membership lookup failing in OBSERVE resolves as a guest (today's path) and records it", async () => {
		vi.stubEnv("ORG_MFA_MODE", "observe");
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
			organization: { deletedAt: null, requireTwoFactor: true },
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.memberFindUnique.mockRejectedValue(new Error("db down"));
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.PROJECT_UPDATE,
				{ user: { twoFactorEnabled: false } },
			),
		).resolves.toEqual({ projectId: PROJECT_ID, organizationId: ORG_ID });
		expect(mocks.warn).toHaveBeenCalledWith(
			"organization.two_factor_lookup_failed",
			{
				userId: ORG_ADMIN_ID,
				organizationId: ORG_ID,
				mode: "observe",
			},
		);
	});

	it("the hybrid membership lookup failing in ENFORCE propagates — fail closed", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.projectFindUnique.mockResolvedValue({
			id: PROJECT_ID,
			organizationId: ORG_ID,
			userId: OWNER_ID,
			organization: { deletedAt: null, requireTwoFactor: true },
		});
		mocks.projectMemberFindUnique.mockResolvedValue({
			role: "EDITOR",
			acceptedAt: new Date(),
			expiresAt: null,
		});
		mocks.memberFindUnique.mockRejectedValue(new Error("db down"));
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertProjectPermission(
				PROJECT_ID,
				ORG_ADMIN_ID,
				Permissions.PROJECT_UPDATE,
				{ user: { twoFactorEnabled: false } },
			),
		).rejects.toThrow("db down");
	});
});

/**
 * `assertSessionOrganizationPermission` — the session-org check for
 * requests without an oRPC tenant context (the atlas runtime door).
 * Gated against the session organization its membership lookup already
 * resolves; the organization row rides that lookup's include.
 */
describe("assertSessionOrganizationPermission — org-MFA gate (session organization)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	function requiringMembership() {
		return {
			role: "admin",
			organization: { deletedAt: null, requireTwoFactor: true },
		};
	}

	it("observe: a caller without 2FA in a requiring session org is allowed and recorded", async () => {
		vi.stubEnv("ORG_MFA_MODE", "observe");
		mocks.getOrganizationMembership.mockResolvedValue(
			requiringMembership(),
		);
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertSessionOrganizationPermission(Permissions.AI_CHAT, {
				userId: ORG_ADMIN_ID,
				activeOrganizationId: ORG_ID,
				twoFactorEnabled: false,
			}),
		).resolves.toBeUndefined();
		expect(mocks.warn).toHaveBeenCalledTimes(1);
		expect(mocks.warn.mock.calls[0]?.[1]).toEqual({
			userId: ORG_ADMIN_ID,
			organizationId: ORG_ID,
			procedurePath: null,
			mode: "observe",
		});
	});

	it("enforce: a caller without 2FA is refused with ORG_TWO_FACTOR_REQUIRED", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.getOrganizationMembership.mockResolvedValue(
			requiringMembership(),
		);
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertSessionOrganizationPermission(Permissions.AI_CHAT, {
				userId: ORG_ADMIN_ID,
				activeOrganizationId: ORG_ID,
				twoFactorEnabled: false,
			}),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
			data: { errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE },
		});
	});

	it("enforce: a compliant caller passes", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.getOrganizationMembership.mockResolvedValue(
			requiringMembership(),
		);
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertSessionOrganizationPermission(Permissions.AI_CHAT, {
				userId: ORG_ADMIN_ID,
				activeOrganizationId: ORG_ID,
				twoFactorEnabled: true,
			}),
		).resolves.toBeUndefined();
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("enforce: a caller supplying neither flag resolves it from the user row (runtime door shape)", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.getOrganizationMembership.mockResolvedValue(
			requiringMembership(),
		);
		mocks.userFindUnique.mockResolvedValue({ twoFactorEnabled: false });
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertSessionOrganizationPermission(Permissions.AI_CHAT, {
				userId: ORG_ADMIN_ID,
				activeOrganizationId: ORG_ID,
			}),
		).rejects.toMatchObject({
			data: { errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE },
		});
		expect(mocks.userFindUnique).toHaveBeenCalledWith({
			where: { id: ORG_ADMIN_ID },
			select: { twoFactorEnabled: true },
		});
	});

	it("enforce: an impersonated caller is exempt", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.getOrganizationMembership.mockResolvedValue(
			requiringMembership(),
		);
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertSessionOrganizationPermission(Permissions.AI_CHAT, {
				userId: ORG_ADMIN_ID,
				activeOrganizationId: ORG_ID,
				twoFactorEnabled: false,
				impersonatedBy: "admin-1",
			}),
		).resolves.toBeUndefined();
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("a session naming no organization passes without any lookup", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		const mod = await import("../orpc/middleware/require-permission");

		await expect(
			mod.assertSessionOrganizationPermission(Permissions.AI_CHAT, {
				userId: ORG_ADMIN_ID,
				activeOrganizationId: null,
				twoFactorEnabled: false,
			}),
		).resolves.toBeUndefined();
		expect(mocks.getOrganizationMembership).not.toHaveBeenCalled();
	});
});
