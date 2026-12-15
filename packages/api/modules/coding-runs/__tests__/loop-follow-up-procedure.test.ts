import { beforeEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";

const m = vi.hoisted(() => ({
	authorize: vi.fn(),
	project: vi.fn(),
	link: vi.fn(),
	audit: vi.fn(),
	dispatch: vi.fn(),
	create: vi.fn(),
	gate: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getStoryById: async () => ({ id: "story" }),
	createTask: m.create,
}));
vi.mock("@repo/logs", () => ({ logDataEvent: m.audit }));
vi.mock("../../projects/lib/project-organization", () => ({
	resolveProjectOrganizationId: async () => "tenant",
}));
vi.mock("../../agent-deployments/lib/lifecycle-dispatcher", () => ({
	dispatchLifecycleEvent: m.dispatch,
}));
vi.mock("../lib/loop-follow-up", async (importOriginal) => ({
	...(await importOriginal<typeof import("../lib/loop-follow-up")>()),
	createReviewFollowUp: m.link,
}));
vi.mock("../../../orpc/middleware/require-permission", () => ({
	authorizeInputOrganization: m.authorize,
}));
vi.mock("../../../orpc/procedures", () => ({
	Permissions: { STORY_CREATE: "create-story", AGENT_READ: "read-run" },
	assertProjectPermission: m.project,
	requireProjectPermission: m.gate,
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
							context: { user: { id: "actor" } },
						});
				},
			};
		},
	},
}));

import { createTaskProcedure } from "../../projects/procedures/stories/tasks/create-task";

const create = createTaskProcedure as unknown as (
	input: unknown,
) => Promise<unknown>;
const task = { id: "one" };
const regular = { projectId: "project", storyId: "story", title: "Review CSV" };
const finding = {
	runId: "run",
	state: "open",
	where: "file.ts:12",
	source: "reviewer",
	evidence: "Quote commas",
	build: {
		base: "a".repeat(40),
		head: "b".repeat(40),
		number: 4,
		owner: "example-org",
		repo: "example-repo",
		revision: 1,
		connectionId: "machine",
	},
};
const input = { ...regular, reviewFinding: finding };
beforeEach(() => {
	vi.clearAllMocks();
	m.audit.mockResolvedValue(undefined);
	m.dispatch.mockResolvedValue(undefined);
	m.create.mockResolvedValue(task);
	m.link.mockResolvedValue({ task, created: true });
});
it("checks run read in both scopes and records one creation without starting an automation", async () => {
	expect(await create(input)).toEqual({ task });
	expect(m.authorize).toHaveBeenCalledWith(
		"read-run",
		"tenant",
		expect.anything(),
		{ requireOrganization: true },
	);
	expect(m.project).toHaveBeenCalledWith(
		"project",
		"actor",
		"read-run",
		expect.anything(),
	);
	expect(m.link).toHaveBeenCalledWith({
		...regular,
		userId: "actor",
		organizationId: "tenant",
		finding,
	});
	expect(m.audit).toHaveBeenCalledWith(
		"CREATE",
		"story_task",
		"one",
		"actor",
		expect.objectContaining({ source: "loop_review_follow_up" }),
	);
	m.link.mockResolvedValueOnce({ task, created: false });
	expect(await create(input)).toEqual({ task });
	expect(m.audit).toHaveBeenCalledTimes(1);
	expect(m.create).not.toHaveBeenCalled();
	expect(m.dispatch).not.toHaveBeenCalled();
});
it.each(["authorize", "project"] as const)(
	"does not create or dispatch on a failed %s check",
	async (gate) => {
		m[gate].mockRejectedValueOnce(new Error("denied"));
		await expect(create(input)).rejects.toThrow("denied");
		expect(m.link).not.toHaveBeenCalled();
		expect(m.audit).not.toHaveBeenCalled();
		expect(m.dispatch).not.toHaveBeenCalled();
	},
);
it("preserves the existing lifecycle for ordinary tasks", async () => {
	await create(regular);
	expect(m.link).not.toHaveBeenCalled();
	expect(m.create).toHaveBeenCalledTimes(1);
	expect(m.dispatch).toHaveBeenCalledTimes(1);
});
