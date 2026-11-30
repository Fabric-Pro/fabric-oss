/**
 * Who may stand a tier's default down.
 *
 * Clearing an override is the same authority as setting one: it changes which
 * prompt every user at and below that tier gets. A gate that only guarded the
 * write would let any member reach the same outcome by removing the admin's row
 * instead of replacing it.
 */

import { call } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	clearAllPromptOverrides,
	clearPromptBinding,
	requireOrganizationAdmin,
	verifyOrganizationMembership,
	recordAuditFromRequest,
} = vi.hoisted(() => ({
	clearAllPromptOverrides: vi.fn(),
	clearPromptBinding: vi.fn(),
	requireOrganizationAdmin: vi.fn(),
	verifyOrganizationMembership: vi.fn(),
	recordAuditFromRequest: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	// Gate off: the superseded-action refusal (Fizzy #2946) is not this file's subject.
	isProposalArtifactEnabledForOrganization: vi.fn(async () => false),
	listPromptDefaultAudience: vi.fn().mockResolvedValue([]),
	markOwnOverrides: vi.fn().mockResolvedValue([]),
	clearAllPromptOverrides,
	clearPromptBinding,
	bindPromptVersion: vi.fn(),
	listPromptsForStages: vi.fn(),
	db: { promptVersion: { findUnique: vi.fn() } },
}));

vi.mock("../../organizations/lib/membership", () => ({
	verifyOrganizationMembership,
}));

vi.mock("../../../lib/audit", () => ({ recordAuditFromRequest }));

// Binding announces the change to whoever is subject to it; not under test here.
vi.mock("../../../lib/notification-service", () => ({
	fanOut: { promptDefaultUpdated: vi.fn() },
}));

vi.mock("../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	const passThrough = () => os.middleware(({ next }) => next());
	return {
		Permissions: {
			PROMPT_READ: "prompt:read",
			PROMPT_UPDATE: "prompt:update",
		},
		requirePermission: passThrough,
		requireInputOrgPermission: passThrough,
		requireOrganizationAdmin,
		resolveOrganizationId: (input: string | null | undefined) =>
			input ?? null,
		tenantProtectedProcedure: os,
	};
});

import { bindProcedures } from "../procedures/bind";

const contextFor = (role: string | null = null) => ({
	headers: new Headers(),
	user: { id: "user-1", role },
	session: { activeOrganizationId: "session-org" },
});

const callClear = (args: {
	scope: "SYSTEM" | "ORG" | "USER";
	organizationId?: string | null;
	role?: string | null;
}) =>
	call(
		bindProcedures.clear,
		{
			targetType: "AGENT",
			targetKey: "test_case_drafter",
			documentType: "GENERAL",
			storyKind: null,
			scope: args.scope,
			organizationId: args.organizationId ?? null,
		},
		{ context: contextFor(args.role) },
	);

describe("prompts.bindings.clear authorization by scope", () => {
	beforeEach(() => {
		clearPromptBinding.mockReset();
		clearPromptBinding.mockResolvedValue({ cleared: true });
		requireOrganizationAdmin.mockReset();
		requireOrganizationAdmin.mockResolvedValue(undefined);
	});

	it("refuses to clear the universal default for a non-platform-admin", async () => {
		await expect(callClear({ scope: "SYSTEM" })).rejects.toThrow(
			/platform admin/i,
		);
		expect(clearPromptBinding).not.toHaveBeenCalled();
	});

	it("lets a platform admin clear the universal default", async () => {
		await callClear({ scope: "SYSTEM", role: "admin" });
		expect(clearPromptBinding).toHaveBeenCalledWith(
			expect.objectContaining({ scope: "SYSTEM" }),
		);
	});

	it("requires org admin to clear an organization override", async () => {
		requireOrganizationAdmin.mockRejectedValue(new Error("FORBIDDEN"));

		await expect(
			callClear({ scope: "ORG", organizationId: "org-1" }),
		).rejects.toThrow();
		expect(requireOrganizationAdmin).toHaveBeenCalledWith(
			"org-1",
			"user-1",
		);
		expect(clearPromptBinding).not.toHaveBeenCalled();
	});

	it("rejects clearing an org override with no organization in context", async () => {
		await expect(
			callClear({ scope: "ORG", organizationId: null }),
		).rejects.toThrow(/organization/i);
		expect(clearPromptBinding).not.toHaveBeenCalled();
	});

	it("lets any user clear their own personal override", async () => {
		await callClear({ scope: "USER" });
		expect(requireOrganizationAdmin).not.toHaveBeenCalled();
		expect(clearPromptBinding).toHaveBeenCalledWith(
			expect.objectContaining({ scope: "USER", userId: "user-1" }),
		);
	});

	it("scopes a personal clear to the caller, never a supplied id", async () => {
		// The identity comes from the session; nothing in the input can point
		// this at somebody else's override.
		await callClear({ scope: "USER" });
		const arg = clearPromptBinding.mock.calls[0][0];
		expect(arg.userId).toBe("user-1");
		expect(arg.organizationId).toBeUndefined();
	});

	it("reports when there was nothing to clear", async () => {
		clearPromptBinding.mockResolvedValue({ cleared: false });
		const result = (await callClear({ scope: "USER" })) as {
			cleared: boolean;
		};
		expect(result.cleared).toBe(false);
	});
});

describe("prompts.bindings.clearAll authorization by role", () => {
	beforeEach(() => {
		clearAllPromptOverrides.mockReset().mockResolvedValue({
			personalCleared: 1,
			organizationCleared: 0,
		});
		verifyOrganizationMembership.mockReset();
		recordAuditFromRequest.mockReset();
	});

	it.each(["owner", "admin"])(
		"clears the selected organization and caller for an organization %s",
		async (role) => {
			verifyOrganizationMembership.mockResolvedValue({
				role,
				organization: { deletedAt: null },
			});
			await call(
				bindProcedures.clearAll,
				{ organizationId: "target-org", confirmOrganization: true },
				{ context: contextFor() },
			);

			expect(verifyOrganizationMembership).toHaveBeenCalledWith(
				"target-org",
				"user-1",
			);
			expect(clearAllPromptOverrides).toHaveBeenCalledWith({
				userId: "user-1",
				organizationId: "target-org",
			});
			expect(recordAuditFromRequest).toHaveBeenCalledOnce();
			expect(recordAuditFromRequest).toHaveBeenCalledWith(
				expect.any(Object),
				expect.objectContaining({
					action: "activity.prompts.bindings.clearAll",
					actor: { type: "user", userId: "user-1" },
					organizationId: "target-org",
					metadata: {
						procedure: "prompts.bindings.clearAll",
						confirmOrganization: true,
						organizationCleared: 0,
					},
				}),
			);
		},
	);

	it.each(["member", "viewer"])(
		"clears only the caller for an organization %s with platform admin role",
		async (role) => {
			verifyOrganizationMembership.mockResolvedValue({
				role,
				organization: { deletedAt: null },
			});
			await call(
				bindProcedures.clearAll,
				{ organizationId: "target-org", confirmOrganization: false },
				{ context: contextFor("admin") },
			);
			expect(clearAllPromptOverrides).toHaveBeenCalledWith({
				userId: "user-1",
				organizationId: undefined,
			});
		},
	);

	it("requires an explicit target organization before writing", async () => {
		await expect(
			call(
				bindProcedures.clearAll,
				{ organizationId: "", confirmOrganization: false },
				{ context: contextFor("admin") },
			),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(verifyOrganizationMembership).not.toHaveBeenCalled();
		expect(clearAllPromptOverrides).not.toHaveBeenCalled();
	});

	it.each([
		{ role: "member", confirmOrganization: true },
		{ role: "admin", confirmOrganization: false },
	])(
		"refuses a stale or unauthorized $role confirmation before writing",
		async ({ role, confirmOrganization }) => {
			verifyOrganizationMembership.mockResolvedValue({
				role,
				organization: { deletedAt: null },
			});
			await expect(
				call(
					bindProcedures.clearAll,
					{ organizationId: "target-org", confirmOrganization },
					{ context: contextFor() },
				),
			).rejects.toMatchObject({ code: "CONFLICT" });
			expect(clearAllPromptOverrides).not.toHaveBeenCalled();
			expect(recordAuditFromRequest).not.toHaveBeenCalled();
		},
	);

	it("refuses a deleted organization at the final membership check", async () => {
		verifyOrganizationMembership.mockResolvedValue({
			role: "admin",
			organization: { deletedAt: new Date("2026-11-28") },
		});
		await expect(
			call(
				bindProcedures.clearAll,
				{ organizationId: "target-org", confirmOrganization: true },
				{ context: contextFor() },
			),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(clearAllPromptOverrides).not.toHaveBeenCalled();
	});

	it("refuses an organization the caller does not belong to before writing", async () => {
		verifyOrganizationMembership.mockResolvedValue(null);
		await expect(
			call(
				bindProcedures.clearAll,
				{ organizationId: "other-org", confirmOrganization: true },
				{ context: contextFor("admin") },
			),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(clearAllPromptOverrides).not.toHaveBeenCalled();
	});

	it("rejects a caller-supplied personal identity", async () => {
		const input = {
			organizationId: "target-org",
			confirmOrganization: false,
			userId: "another-user",
		};
		await expect(
			call(bindProcedures.clearAll, input, { context: contextFor() }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(clearAllPromptOverrides).not.toHaveBeenCalled();
	});
});
