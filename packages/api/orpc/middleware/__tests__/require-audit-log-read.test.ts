/**
 * Unit tests for `isDeploymentAdmin` and the audit-log permission
 * middleware factories.
 *
 * - `isDeploymentAdmin` parsing rules (empty env, whitespace,
 *   case-insensitivity, malformed entries, empty input guard).
 * - Middleware behaviour: personal pass-through, env-admin bypass,
 *   member role enforcement, non-member FORBIDDEN.
 *
 * Spec: docs/audit-log/README.md §5.3,
 * §13.1.
 */

import { ORPCError } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORG_TWO_FACTOR_REQUIRED_ERROR_CODE } from "../../../lib/org-mfa-gate";

const mocks = vi.hoisted(() => ({
	memberFindUnique: vi.fn(),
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

vi.mock("@repo/database", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		db: {
			...((actual.db ?? {}) as Record<string, unknown>),
			member: {
				findUnique: mocks.memberFindUnique,
			},
		},
	};
});

import {
	isDeploymentAdmin,
	requireAuditLogExportOrDeploymentAdmin,
	requireAuditLogReadOrDeploymentAdmin,
} from "../require-audit-log-read";

describe("isDeploymentAdmin", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("returns false when the env var is unset", () => {
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "");
		expect(isDeploymentAdmin("alice@example.com")).toBe(false);
	});

	it("returns false when the env var is whitespace only", () => {
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "   ");
		expect(isDeploymentAdmin("alice@example.com")).toBe(false);
	});

	it("matches a single email exactly", () => {
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "sre@example.com");
		expect(isDeploymentAdmin("sre@example.com")).toBe(true);
	});

	it("matches case-insensitively in both directions", () => {
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "A@EXAMPLE.COM");
		expect(isDeploymentAdmin("a@example.com")).toBe(true);
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "a@example.com");
		expect(isDeploymentAdmin("A@EXAMPLE.COM")).toBe(true);
	});

	it("trims surrounding whitespace on every entry", () => {
		vi.stubEnv(
			"FABRIC_DEPLOYMENT_ADMIN_EMAILS",
			" a@example.com , c@example.org ",
		);
		expect(isDeploymentAdmin("a@example.com")).toBe(true);
		expect(isDeploymentAdmin("c@example.org")).toBe(true);
	});

	it("skips empty entries from leading, trailing, and adjacent commas", () => {
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", ",,a@example.com,,");
		expect(isDeploymentAdmin("a@example.com")).toBe(true);
		// Empty entries must not match the empty input — defense-in-depth.
		expect(isDeploymentAdmin("")).toBe(false);
		expect(isDeploymentAdmin(null)).toBe(false);
		expect(isDeploymentAdmin(undefined)).toBe(false);
	});

	it("does not match an email that is not in the list", () => {
		vi.stubEnv(
			"FABRIC_DEPLOYMENT_ADMIN_EMAILS",
			"sre@example.com,ops@example.com",
		);
		expect(isDeploymentAdmin("attacker@example.com")).toBe(false);
	});

	it("ignores trailing whitespace inside the input email", () => {
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "sre@example.com");
		expect(isDeploymentAdmin("  sre@example.com  ")).toBe(true);
	});
});

/**
 * Run a middleware factory against a synthetic ctx/input pair. The
 * middleware shape from oRPC is `(args, input) => Promise<unknown>` —
 * we provide a no-op `next` and capture whether it was invoked.
 */
async function runMiddleware(
	mw: ReturnType<typeof requireAuditLogReadOrDeploymentAdmin>,
	context: {
		user: { id: string; email: string; twoFactorEnabled?: boolean | null };
		session?: { impersonatedBy?: string | null };
	},
	input: { organizationId?: string | null },
	path: readonly string[] = ["audit", "list"],
): Promise<{ called: boolean; error: unknown }> {
	let called = false;
	let error: unknown = null;
	try {
		const factory = mw as unknown as (
			args: {
				context: typeof context;
				next: () => Promise<unknown>;
				path: readonly string[];
			},
			input: unknown,
		) => Promise<unknown>;
		await factory(
			{
				context,
				next: async () => {
					called = true;
					return undefined;
				},
				path,
			},
			input,
		);
	} catch (err) {
		error = err;
	}
	return { called, error };
}

describe("requireAuditLogReadOrDeploymentAdmin middleware", () => {
	beforeEach(() => {
		mocks.memberFindUnique.mockReset();
		vi.unstubAllEnvs();
	});

	it("passes through for personal-context calls (no organizationId)", async () => {
		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "a@example.com" } },
			{},
		);
		expect(called).toBe(true);
		expect(error).toBeNull();
		expect(mocks.memberFindUnique).not.toHaveBeenCalled();
	});

	it("passes through for explicit personal context (organizationId: null)", async () => {
		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "a@example.com" } },
			{ organizationId: null },
		);
		expect(called).toBe(true);
		expect(error).toBeNull();
	});

	it("bypasses membership and role for deployment-admin emails", async () => {
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "sre@example.com");
		mocks.memberFindUnique.mockResolvedValue(null);

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "sre@example.com" } },
			{ organizationId: "org-1" },
		);
		expect(called).toBe(true);
		expect(error).toBeNull();
		expect(mocks.memberFindUnique).not.toHaveBeenCalled();
	});

	it("throws FORBIDDEN when the caller is not a member of the org", async () => {
		mocks.memberFindUnique.mockResolvedValue(null);

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "a@example.com" } },
			{ organizationId: "org-1" },
		);
		expect(called).toBe(false);
		expect(error).toBeInstanceOf(ORPCError);
		expect((error as { message: string }).message).toMatch(/not a member/);
	});

	it("throws FORBIDDEN for a viewer role (no audit_log:read grant)", async () => {
		mocks.memberFindUnique.mockResolvedValue({ role: "viewer" });

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "a@example.com" } },
			{ organizationId: "org-1" },
		);
		expect(called).toBe(false);
		expect(error).toBeInstanceOf(ORPCError);
		expect((error as { message: string }).message).toMatch(
			/Missing required permission/,
		);
	});

	it("passes through for admin role (has org_audit_log:read)", async () => {
		mocks.memberFindUnique.mockResolvedValue({ role: "admin" });

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "a@example.com" } },
			{ organizationId: "org-1" },
		);
		expect(called).toBe(true);
		expect(error).toBeNull();
	});

	it("passes through for owner role", async () => {
		mocks.memberFindUnique.mockResolvedValue({ role: "owner" });

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "a@example.com" } },
			{ organizationId: "org-1" },
		);
		expect(called).toBe(true);
		expect(error).toBeNull();
	});

	it("export middleware FORBIDS member role (no audit_log:export grant)", async () => {
		mocks.memberFindUnique.mockResolvedValue({ role: "member" });

		const mw = requireAuditLogExportOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{ user: { id: "u1", email: "a@example.com" } },
			{ organizationId: "org-1" },
		);
		expect(called).toBe(false);
		expect(error).toBeInstanceOf(ORPCError);
	});
});

/**
 * The org-MFA gate in the audit-log middleware (SOC 2 CC6.1, AUTH-1).
 * These procedures deliberately use `protectedProcedure`, so no tenant
 * middleware gates them — the flag rides THIS gate's membership lookup,
 * evaluated against the TARGET org named by the input. The deployment-
 * admin bypass and personal pass-through return before it, by design.
 */
describe("audit-log middleware — org-MFA gate (target organization)", () => {
	beforeEach(() => {
		mocks.memberFindUnique.mockReset();
		mocks.warn.mockReset();
		vi.unstubAllEnvs();
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	function requiringAdmin() {
		return {
			role: "admin",
			organization: { requireTwoFactor: true },
		};
	}

	it("observe: a member without 2FA in a requiring org is allowed and recorded", async () => {
		vi.stubEnv("ORG_MFA_MODE", "observe");
		mocks.memberFindUnique.mockResolvedValue(requiringAdmin());

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{
				user: {
					id: "u1",
					email: "a@example.com",
					twoFactorEnabled: false,
				},
			},
			{ organizationId: "org-1" },
		);

		expect(called).toBe(true);
		expect(error).toBeNull();
		expect(mocks.warn).toHaveBeenCalledTimes(1);
		expect(mocks.warn.mock.calls[0]?.[1]).toEqual({
			userId: "u1",
			organizationId: "org-1",
			procedurePath: "audit.list",
			mode: "observe",
		});
		// The flag rode the existing membership lookup — still one query,
		// and the select now asks for it.
		expect(mocks.memberFindUnique).toHaveBeenCalledTimes(1);
		expect(mocks.memberFindUnique).toHaveBeenCalledWith(
			expect.objectContaining({
				select: {
					role: true,
					organization: { select: { requireTwoFactor: true } },
				},
			}),
		);
	});

	it("enforce: a member without 2FA in a requiring org is refused with ORG_TWO_FACTOR_REQUIRED", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.memberFindUnique.mockResolvedValue(requiringAdmin());

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{
				user: {
					id: "u1",
					email: "a@example.com",
					twoFactorEnabled: false,
				},
			},
			{ organizationId: "org-1" },
		);

		expect(called).toBe(false);
		expect(error).toBeInstanceOf(ORPCError);
		expect((error as ORPCError<string, unknown>).code).toBe("FORBIDDEN");
		expect(
			(error as ORPCError<string, { errorCode?: string }>).data,
		).toEqual({ errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE });
	});

	it("enforce: the export middleware is gated the same way", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.memberFindUnique.mockResolvedValue(requiringAdmin());

		const mw = requireAuditLogExportOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{
				user: {
					id: "u1",
					email: "a@example.com",
					twoFactorEnabled: false,
				},
			},
			{ organizationId: "org-1" },
			["audit", "export"],
		);

		expect(called).toBe(false);
		expect(
			(error as ORPCError<string, { errorCode?: string }>).data,
		).toEqual({ errorCode: ORG_TWO_FACTOR_REQUIRED_ERROR_CODE });
	});

	it("enforce: a compliant member (2FA enabled) passes", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.memberFindUnique.mockResolvedValue(requiringAdmin());

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{
				user: {
					id: "u1",
					email: "a@example.com",
					twoFactorEnabled: true,
				},
			},
			{ organizationId: "org-1" },
		);

		expect(called).toBe(true);
		expect(error).toBeNull();
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("enforce: an impersonated session is exempt", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		mocks.memberFindUnique.mockResolvedValue(requiringAdmin());

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{
				user: {
					id: "u1",
					email: "a@example.com",
					twoFactorEnabled: false,
				},
				session: { impersonatedBy: "admin-1" },
			},
			{ organizationId: "org-1" },
		);

		expect(called).toBe(true);
		expect(error).toBeNull();
		expect(mocks.warn).not.toHaveBeenCalled();
	});

	it("enforce: the deployment-admin bypass is unaffected (not a member path)", async () => {
		vi.stubEnv("ORG_MFA_MODE", "enforce");
		vi.stubEnv("FABRIC_DEPLOYMENT_ADMIN_EMAILS", "sre@example.com");

		const mw = requireAuditLogReadOrDeploymentAdmin();
		const { called, error } = await runMiddleware(
			mw,
			{
				user: {
					id: "u1",
					email: "sre@example.com",
					twoFactorEnabled: false,
				},
			},
			{ organizationId: "org-1" },
		);

		expect(called).toBe(true);
		expect(error).toBeNull();
		expect(mocks.memberFindUnique).not.toHaveBeenCalled();
	});
});
