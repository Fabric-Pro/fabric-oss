import { describe, expect, it, vi } from "vitest";

// Stub @repo/database so importing `../inbox` does not pull in the Prisma
// client singleton (which throws when DATABASE_URL is not set in unit tests).
const queries = vi.hoisted(() => ({
	member: vi.fn(),
	runs: vi.fn(),
	servers: vi.fn(),
	tasks: vi.fn(),
	deployments: vi.fn(),
	readRun: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("../../../external-api/procedures/get-execution", () => ({
	readableRunInstances: queries.readRun,
}));
vi.mock("@repo/database", () => ({
	db: {
		userStoryComment: { findMany: async () => [] },
		storyTaskComment: { findMany: async () => [] },
		codingRun: { findMany: queries.runs },
		projectRemoteAgentServer: { findMany: queries.servers },
		agentTask: { findMany: queries.tasks },
		agentDeploymentExecution: { findMany: queries.deployments },
	},
}));

vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: queries.member,
}));

vi.mock("../../../../orpc/procedures", () => {
	const chainable: any = {
		use: () => chainable,
		route: () => chainable,
		input: () => chainable,
		output: () => chainable,
		handler: (execute: unknown) => execute,
	};
	return {
		tenantProtectedProcedure: chainable,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requireInputOrgPermission: () => (c: unknown) => c,
		resolveOrganizationId: (organizationId: string | null) =>
			organizationId,
	};
});

import {
	codingInboxState,
	listAgentInbox,
	mapAgentReplyStatus,
} from "../inbox";

describe("agent inbox status mapping", () => {
	it("uses metadata.status to mark Fabric replies as failed", () => {
		expect(mapAgentReplyStatus({ status: "failed" })).toBe("failed");
	});

	it("does not infer failure from reply text", () => {
		expect(
			mapAgentReplyStatus({
				note: "I couldn't generate a reply: old text should not drive status",
			}),
		).toBe("completed");
	});

	it("treats missing, null, and non-object metadata as completed", () => {
		expect(mapAgentReplyStatus(undefined)).toBe("completed");
		expect(mapAgentReplyStatus(null)).toBe("completed");
		expect(mapAgentReplyStatus("failed")).toBe("completed");
		expect(mapAgentReplyStatus(["failed"])).toBe("completed");
	});
});

describe("coding inbox", () => {
	const run = {
		provider: "LOOP",
		status: "RUNNING",
		mergedAt: null,
		pullRequestNumber: null,
		providerMetadata: {},
	};
	it.each(["AWAITING_APPROVAL", "AWAITING_REVIEW", "DEMO_READY"])(
		"includes %s decisions",
		(status) => {
			expect(codingInboxState({ ...run, status }).status).toBe(
				"needs_review",
			);
		},
	);
	it("distinguishes blocked, delivered and merged work from running work", () => {
		expect(codingInboxState(run).status).toBe("running");
		expect(
			codingInboxState({
				...run,
				providerMetadata: { loop: { state: "needs_human" } },
			}).status,
		).toBe("needs_review");
		expect(
			codingInboxState({
				...run,
				providerMetadata: { loop: { unreachable: true } },
			}).status,
		).toBe("failed");
		const delivered = { ...run, status: "COMPLETED", pullRequestNumber: 8 };
		expect(codingInboxState(delivered).description).toBe("Review PR #8");
		expect(
			codingInboxState({ ...delivered, mergedAt: new Date() }).status,
		).toBe("completed");
	});
});

const invoke = listAgentInbox as unknown as (
	args: unknown,
) => Promise<{ items: Array<{ id: string; target: { loopRunId: string } }> }>;
const read = () =>
	invoke({
		input: { organizationId: "org", limit: 50, status: "attention" },
		context: { user: { id: "viewer" } },
	});
it("rejects a non-member before reading the workspace", async () => {
	queries.member.mockResolvedValue(false);
	await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(queries.runs).not.toHaveBeenCalled();
});
it("scopes attention before taking a page, omits private and mismatched runs, and returns only public links", async () => {
	queries.member.mockResolvedValue(true);
	queries.tasks.mockResolvedValue([]);
	queries.deployments.mockResolvedValue([]);
	queries.servers.mockResolvedValue([
		{ projectId: "p", id: "shared", scope: "TEAM", kind: "FABRIC_LOOP" },
	]);
	const run = {
		projectId: "p",
		project: { id: "p", name: "Project" },
		story: { projectId: "p", id: "s", title: "Story", identifier: "123" },
		provider: "LOOP",
		status: "AWAITING_APPROVAL",
		createdAt: new Date(),
		updatedAt: new Date(),
		externalUrl: "https://machine.example.test",
	};
	const row = (id: string) => ({
		...run,
		id,
		providerMetadata: {
			executionTarget: { connectionId: id },
			name: "sensitive machine name",
		},
	});
	queries.runs.mockResolvedValue([
		row("private"),
		row("shared"),
		{ ...row("bad"), story: { ...run.story, projectId: "other" } },
	]);
	const result = await read();
	expect(queries.runs.mock.calls[0][0].where).toMatchObject({
		organizationId: "org",
		project: {
			organizationId: "org",
			deletedAt: null,
			OR: [
				{ userId: "viewer" },
				{
					members: {
						some: {
							userId: "viewer",
							acceptedAt: { not: null },
							OR: [
								{ expiresAt: null },
								{ expiresAt: { gt: expect.any(Date) } },
							],
						},
					},
				},
			],
		},
		OR: expect.arrayContaining([
			expect.objectContaining({
				status: { in: expect.arrayContaining(["AWAITING_APPROVAL"]) },
			}),
		]),
	});
	expect(queries.servers.mock.calls[0][0].where.OR).toEqual([
		{ userId: "viewer" },
		{ scope: "TEAM" },
	]);
	expect(result.items.map((i) => i.target.loopRunId)).toEqual(["shared"]);
	expect(JSON.stringify(result)).not.toMatch(
		/machine.example|sensitive machine|private/,
	);
});

it("restricts active and failed rows before applying the per-source limit", async () => {
	queries.member.mockResolvedValue(true);
	queries.runs.mockResolvedValue([]);
	queries.tasks.mockResolvedValue([]);
	queries.deployments.mockResolvedValue([]);
	for (const status of ["running", "failed"]) {
		await invoke({
			input: { organizationId: "org", status, limit: 1 },
			context: { user: { id: "viewer" } },
		});
		expect(
			queries.deployments.mock.lastCall?.[0].where.status.in,
		).toContain(status.toUpperCase());
		expect(queries.tasks.mock.lastCall?.[0].where.NOT).toBeDefined();
	}
	expect(JSON.stringify(queries.runs.mock.lastCall?.[0].where)).toContain(
		"unreachable",
	);
});

it("links visible deployment rows by internal run ID only when the viewer can read the run", async () => {
	queries.member.mockResolvedValue(true);
	queries.runs.mockResolvedValue([]);
	queries.servers.mockResolvedValue([]);
	queries.tasks.mockResolvedValue([]);
	const row = {
		userId: "viewer",
		executionId: "external",
		deployment: { name: "Build", id: "d", instanceId: "agent" },
		status: "WAITING_INPUT",
		createdAt: new Date(),
		triggerType: "MANUAL",
	};
	queries.deployments.mockResolvedValue([
		{ ...row, id: "allowed" },
		{ ...row, id: "denied" },
		{ ...row, id: "other", userId: "another" },
		{ ...row, id: "unavailable" },
	]);
	queries.readRun.mockResolvedValue(new Map([["allowed", "agent"]]));
	const { items } = await read();
	expect(queries.readRun).toHaveBeenLastCalledWith(
		["allowed", "denied", "unavailable"],
		{ userId: "viewer", organizationId: "org" },
	);
	expect(items.map((item) => item.target)).toEqual([
		{ agentRun: { instanceId: "agent", executionId: "allowed" } },
		undefined,
		undefined,
		undefined,
	]);
});
