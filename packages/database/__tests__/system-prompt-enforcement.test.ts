import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	user: vi.fn(),
	member: vi.fn(),
	findBinding: vi.fn(),
	findDefault: vi.fn(),
	findAffected: vi.fn(),
	findVersion: vi.fn(),
	update: vi.fn(),
	updateMany: vi.fn(),
	lock: vi.fn(),
	lineage: vi.fn(),
	audit: vi.fn(),
}));

vi.mock("../prisma/client", () => {
	const tx = {
		user: { findUnique: h.user },
		member: { findUnique: h.member },
		promptBinding: {
			findUnique: h.findBinding,
			findFirst: h.findDefault,
			findMany: h.findAffected,
			update: h.update,
			updateMany: h.updateMany,
		},
		promptVersion: { findUnique: h.findVersion },
		$executeRaw: h.lock,
		$queryRaw: h.lineage,
	};
	return {
		db: {
			...tx,
			$transaction: async (run: (client: typeof tx) => Promise<object>) =>
				run(tx),
		},
	};
});
vi.mock("../prisma/queries/audit-log", () => ({ recordAuditTx: h.audit }));

import { setSystemPromptEnforcement } from "../prisma/queries/prompt-enforcement";

const action = {
	targetType: "AGENT",
	targetKey: "example-action",
	documentType: "GENERAL",
	storyKind: null,
} as const;
const binding = {
	...action,
	id: "example-binding",
	scope: "SYSTEM",
	userId: null,
	organizationId: null,
	projectId: null,
	isDefault: true,
	systemEnforced: false,
	promptVersionId: "example-version",
	updatedAt: new Date("2026-11-30T12:00:00.000Z"),
	promptVersion: { promptId: "example-prompt", prompt: { scope: "SYSTEM" } },
};
const input = {
	bindingId: binding.id,
	expectedPromptVersionId: binding.promptVersionId,
	expectedUpdatedAt: binding.updatedAt,
	enabled: true,
};
const actor = { userId: "example-actor", type: "user" } as const;

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubEnv("OPERATOR_ORGANIZATION_ID", "");
	h.user.mockResolvedValue({
		id: actor.userId,
		role: "admin",
		email: "operator@example.com",
		name: "Example Operator",
	});
	h.findBinding.mockResolvedValue(binding);
	h.findAffected.mockResolvedValue([]);
	h.lineage.mockResolvedValue([{ id: "example-prompt" }]);
	h.update.mockResolvedValue(binding);
	h.updateMany.mockResolvedValue({ count: 0 });
});
afterEach(() => vi.unstubAllEnvs());

describe("enforcement transaction boundary", () => {
	it("rechecks a revoked platform role after waiting, before reading any org defaults", async () => {
		h.user
			.mockResolvedValueOnce({ id: actor.userId, role: "admin" })
			.mockResolvedValueOnce({ id: actor.userId, role: "user" });
		await expect(
			setSystemPromptEnforcement(input, actor),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(h.lock).toHaveBeenCalledTimes(2);
		expect(h.findAffected).not.toHaveBeenCalled();
		expect(h.update).not.toHaveBeenCalled();
		expect(h.audit).not.toHaveBeenCalled();
	});

	it("uses current operator membership inside the transaction both before and after locks", async () => {
		vi.stubEnv("OPERATOR_ORGANIZATION_ID", "example-operator-org");
		h.member
			.mockResolvedValueOnce({ id: "example-membership" })
			.mockResolvedValueOnce(null);
		await expect(
			setSystemPromptEnforcement(input, actor),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(h.member).toHaveBeenCalledTimes(2);
		expect(h.update).not.toHaveBeenCalled();
	});

	it.each([
		{ ...binding, targetType: "FEATURE" },
		{ ...binding, targetType: "WORKFLOW" },
		{ ...binding, targetType: "DOCUMENT" },
		{ ...binding, scope: "ORG" },
		{ ...binding, isDefault: false },
		{ ...binding, projectId: "example-project" },
		{ ...binding, promptVersionId: "changed-version" },
	])(
		"refuses unsupported or stale System associations without mutation",
		async (current) => {
			h.findBinding.mockResolvedValue(current);
			await expect(
				setSystemPromptEnforcement(input, actor),
			).rejects.toMatchObject({ code: "CONFLICT" });
			expect(h.findAffected).not.toHaveBeenCalled();
			expect(h.update).not.toHaveBeenCalled();
		},
	);

	it("takes the prompt invariant lock before the action lock and uses exact XOR cleanup predicates", async () => {
		await setSystemPromptEnforcement(input, actor);
		expect(h.lock.mock.calls.map(([sql]) => sql.join("?"))).toEqual([
			expect.stringContaining("5263942::int"),
			expect.stringContaining("5263941::int"),
		]);
		expect(h.findAffected).toHaveBeenCalledWith({
			where: {
				...action,
				scope: "ORG",
				userId: null,
				organizationId: { not: null },
				projectId: null,
				isDefault: true,
				promptVersion: { promptId: { in: ["example-prompt"] } },
			},
			select: { id: true, organizationId: true },
		});
		expect(h.audit.mock.calls[0][0].promptBinding.update).toBe(h.update);
	});

	it("refuses a changed expected count before state or audit writes", async () => {
		h.findAffected.mockResolvedValue([
			{ id: "example-org-binding", organizationId: "example-org" },
		]);
		await expect(
			setSystemPromptEnforcement(
				{ ...input, expectedClearedOrganizationBindings: 0 },
				actor,
			),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(h.update).not.toHaveBeenCalled();
		expect(h.audit).not.toHaveBeenCalled();
	});

	it("returns an exact-state retry without evaluating org defaults or emitting again", async () => {
		h.findBinding.mockResolvedValue({ ...binding, systemEnforced: true });
		expect(await setSystemPromptEnforcement(input, actor)).toMatchObject({
			changed: false,
			clearedOrganizationBindings: 0,
		});
		expect(h.findAffected).not.toHaveBeenCalled();
		expect(h.audit).not.toHaveBeenCalled();
	});
});
