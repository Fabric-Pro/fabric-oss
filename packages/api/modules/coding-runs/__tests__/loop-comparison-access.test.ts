import { beforeEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";

const mocks = vi.hoisted(() => ({
	get: vi.fn(),
	project: vi.fn(),
	access: vi.fn(),
	permission: vi.fn(),
	getToken: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getCodingRun: mocks.get,
	hasProjectAccess: mocks.access,
	db: { projectRemoteAgentServer: { findMany: mocks.project } },
}));
vi.mock("@repo/integrations/github", () => ({
	getOwnGitHubSearchToken: mocks.getToken,
}));
vi.mock("../../projects/lib/project-organization", () => ({
	resolveProjectOrganizationId: async () => "example-org",
}));
vi.mock("../../../orpc/procedures", () => ({
	Permissions: { AGENT_READ: "read-run", REPOSITORY_READ: "read-repo" },
	requireInputOrgPermission: vi.fn(),
	assertProjectPermission: mocks.permission,
	resolveOrganizationId: () => "example-org",
	tenantProtectedProcedure: {
		use() {
			return this;
		},
		route() {
			return this;
		},
		input(schema: ZodType) {
			return {
				handler(fn: (args: unknown) => unknown) {
					return (input: unknown) =>
						fn({
							input: schema.parse(input),
							context: {
								user: { id: "example-user" },
								session: {},
							},
						});
				},
			};
		},
	},
}));

import { getCodingRunProcedure } from "../procedures/get-coding-run";

const read = getCodingRunProcedure as unknown as (
	input: unknown,
) => Promise<unknown>;
const build = {
	base: "a".repeat(40),
	head: "b".repeat(40),
	revision: 3,
	connectionId: "example-machine",
	number: 7,
	owner: "example-org",
	repo: "example-repo",
};
const input = {
	id: "example-run",
	comparison: {
		projectId: "example-project",
		storyId: "example-story",
		build,
	},
};
const run = {
	...input.comparison,
	id: input.id,
	provider: "LOOP",
	organizationId: "example-org",
	repositoryOwner: build.owner,
	repositoryName: build.repo,
	pullRequestNumber: build.number,
	pullRequestUrl: "https://github.com/example-org/example-repo/pull/7",
	providerMetadata: {
		executionTarget: {
			connectionId: build.connectionId,
			kind: "FABRIC_LOOP",
		},
		loop: build,
	},
	loopEvidence: { head: build.head },
};
beforeEach(() => {
	vi.resetAllMocks();
	mocks.get.mockResolvedValue(run);
	mocks.access.mockResolvedValue(true);
	mocks.project.mockResolvedValue([
		{ id: build.connectionId, projectId: run.projectId },
	]);
	mocks.getToken.mockResolvedValue(null);
});
it("keeps a normal read free of comparison requests", async () => {
	expect(await read({ id: input.id })).not.toHaveProperty("loopComparison");
	expect(mocks.getToken).not.toHaveBeenCalled();
});
it("stops before contacting GitHub on a scope mismatch, hidden run, or missing repository permission", async () => {
	for (const overrides of [
		{ storyId: "other" },
		{ projectId: "other" },
		{ organizationId: "other" },
	]) {
		mocks.get.mockResolvedValueOnce({ ...run, ...overrides });
		await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	}
	mocks.project.mockResolvedValueOnce([]);
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	mocks.permission
		.mockResolvedValueOnce(true)
		.mockRejectedValueOnce(new Error("Denied"));
	await expect(read(input)).rejects.toThrow("Denied");
	expect(mocks.permission).toHaveBeenLastCalledWith(
		run.projectId,
		"example-user",
		"read-repo",
		expect.anything(),
	);
	expect(mocks.getToken).not.toHaveBeenCalled();
});
it("rechecks the private projection and evidence after awaiting the provider", async () => {
	mocks.project
		.mockResolvedValueOnce([
			{ id: build.connectionId, projectId: run.projectId },
		])
		.mockResolvedValueOnce([]);
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	mocks.get
		.mockResolvedValueOnce(run)
		.mockResolvedValueOnce({ ...run, loopEvidence: { head: build.base } });
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(mocks.getToken).toHaveBeenCalledTimes(2);
	expect(await read(input)).toMatchObject({
		loopComparison: { state: "connect" },
	});
});
