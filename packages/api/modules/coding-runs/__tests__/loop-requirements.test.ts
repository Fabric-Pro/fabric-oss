import { ORPCError } from "@orpc/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { ZodType } from "zod";

const m = vi.hoisted(() => ({
	run: vi.fn(),
	access: vi.fn(),
	visible: vi.fn(),
	server: vi.fn(),
	latest: vi.fn(),
	story: vi.fn(),
	permission: vi.fn(),
	tenant: vi.fn(),
	sources: vi.fn(),
	markPlanned: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getCodingRun: m.run,
	hasProjectAccess: m.access,
	db: {
		projectRemoteAgentServer: { findMany: m.visible, findFirst: m.server },
		codingRun: { findFirst: m.latest },
		userStory: { findFirst: m.story },
	},
	markPlannedOverviewFieldsForPrompt: m.markPlanned,
	// Read by the real `loopContextSources` in the Loop round-trip test;
	// `resetAllMocks` leaves it returning undefined, so no decision is read.
	canReadLoopDecisions: vi.fn(),
}));
vi.mock("@repo/temporal/coding-execution", async () => ({
	...(await import(
		"../../../../temporal/src/lib/coding-execution/loop-request"
	)),
	loopSubmitSnapshot: (
		await import(
			"../../../../temporal/src/lib/coding-execution/loop-client"
		)
	).loopSubmitSnapshot,
	loopContextSources: m.sources,
}));
vi.mock("../../projects/lib/project-organization", () => ({
	resolveProjectOrganizationId: m.tenant,
}));
vi.mock("../../../orpc/procedures", () => ({
	Permissions: {
		AGENT_READ: "read-run",
		STORY_READ: "read-story",
		ARCHITECTURE_DECISION_READ: "read-decision",
	},
	requireInputOrgPermission: vi.fn(),
	assertProjectPermission: m.permission,
	resolveOrganizationId: () => "org",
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
							context: { user: { id: "actor" }, session: {} },
						});
				},
			};
		},
	},
}));

import { OVERVIEW_PLANNED_MARKER } from "@repo/database/src/project-overview-prompt-marking";
import { getCodingRunProcedure } from "../procedures/get-coding-run";

const read = getCodingRunProcedure as unknown as (
	input: unknown,
) => Promise<unknown>;
const source = {
	kind: "meeting-decision",
	ref: "ADR-01.v1",
	text: "Private text",
};
const stack = { kind: "stack", ref: "tech-stack", text: "TypeScript" };
const projectId = "project";
const storyId = "story";
const sessionId = "item";
const id = "run";
const scope = { projectId, storyId, sessionId };
const input = { id, organizationId: "org", requirementCheck: scope };
const story = {
	identifier: "F1",
	title: "CSV",
	description: null,
	tasks: [],
	acceptanceCriteria: null,
	project: { techStack: ["TypeScript"] },
};
const body = {
	title: "CSV",
	description: "# F1: CSV",
	repo: "example-org/example-repo",
	criteria: [],
	gates: [],
	external: { system: "fabric", runId: id, projectId, storyId },
	contextSnapshot: {
		projectId,
		storyId,
		version: 1,
		sources: [stack, source],
	},
};
const server = { id: "machine", projectId, kind: "FABRIC_LOOP", scope: "TEAM" };
const run = {
	id,
	projectId,
	storyId,
	organizationId: "org",
	provider: "LOOP",
	providerSessionId: sessionId,
	repositoryOwner: "example-org",
	repositoryName: "example-repo",
	providerMetadata: {
		executionTarget: { kind: "FABRIC_LOOP", connectionId: server.id },
	},
	promptText: JSON.stringify(body),
};
beforeEach(() => {
	vi.resetAllMocks();
	// Planned marking off (Fizzy #2188): the fields come back untouched.
	m.markPlanned.mockImplementation(async (fields: unknown) => fields);
	m.access.mockResolvedValue(true);
	m.run.mockResolvedValue(run);
	m.visible.mockResolvedValue([server]);
	m.latest.mockResolvedValue(run);
	m.server.mockResolvedValue(server);
	m.story.mockResolvedValue(story);
	m.tenant.mockResolvedValue("org");
	m.sources.mockResolvedValue([source]);
});
it("only compares on demand, binds the actor and ignores unrelated changes", async () => {
	expect(await read({ id })).not.toHaveProperty("loopRequirements");
	expect(m.story).not.toHaveBeenCalled();
	m.sources.mockResolvedValue([source, { ...source, ref: "ADR-02.v2" }]);
	const response = await read(input);
	expect(m.sources).toHaveBeenCalledWith(projectId, storyId, "org", "actor");
	expect(response).toMatchObject({
		promptText: null,
		loopRequirements: {
			state: "checked",
			changed: [],
			references: [
				{ submitted: source.ref, current: source.ref, changed: false },
			],
		},
	});
	expect(JSON.stringify(response)).not.toContain("Private text");
});
it("checks exact text even if the version did not advance and flags open tasks and changed criteria", async () => {
	m.story.mockResolvedValue({
		...story,
		tasks: [
			{
				id: "new",
				title: "Additional work",
				description: null,
				identifier: "T1",
			},
		],
		acceptanceCriteria: "Export",
	});
	m.sources.mockResolvedValue([{ ...source, text: "Rewritten" }]);
	expect(await read(input)).toMatchObject({
		loopRequirements: {
			changed: ["story", "criteria", "decision"],
			references: [{ changed: true }],
		},
	});
});
it("handles an unselected stack and decisions without looking up references", async () => {
	m.run.mockResolvedValue({
		...run,
		promptText: JSON.stringify({ ...body, contextSnapshot: undefined }),
	});
	m.story.mockResolvedValue({
		...story,
		project: { techStack: ["New stack"] },
	});
	expect(await read(input)).toMatchObject({
		loopRequirements: { changed: [], references: [] },
	});
	expect(m.sources).not.toHaveBeenCalled();
});
it("keeps a restricted comparison distinct from a match", async () => {
	m.permission.mockImplementation(async (_p, _u, permission) => {
		if (permission === "read-decision") {
			throw new ORPCError("FORBIDDEN");
		}
	});
	const result = await read(input);
	expect(result).toMatchObject({
		loopRequirements: {
			restricted: true,
			references: [],
			missingDecision: false,
		},
	});
	expect(JSON.stringify(result)).not.toContain("ADR-01");
	expect(m.sources).not.toHaveBeenCalled();
});
it.each([{ projectId: "other" }, { storyId: "other" }, { sessionId: "other" }])(
	"rejects a different scope %#",
	async (other) => {
		await expect(
			read({ ...input, requirementCheck: { ...scope, ...other } }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(m.story).not.toHaveBeenCalled();
	},
);
it("withholds comparisons for private projections or denied project reads", async () => {
	m.visible.mockResolvedValueOnce([]);
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	m.permission.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
	await expect(read(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
	m.tenant.mockRejectedValueOnce(new ORPCError("BAD_REQUEST"));
	await expect(read(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(m.story).not.toHaveBeenCalled();
});
it("rechecks the binding, server and permissions after source loading", async () => {
	m.server.mockResolvedValueOnce(null);
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	m.latest.mockResolvedValueOnce({ providerMetadata: {} });
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	m.sources.mockImplementationOnce(async () => {
		m.permission.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
		return [source];
	});
	await expect(read(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
});
it.each([
	null,
	"{",
	"{}",
	JSON.stringify({ ...body, repo: "other/repo" }),
	JSON.stringify({
		...body,
		external: { ...body.external, runId: "different" },
	}),
	JSON.stringify({
		...body,
		contextSnapshot: { ...body.contextSnapshot, storyId: "other" },
	}),
])(
	"never treats an absent or misbound snapshot as current %#",
	async (promptText) => {
		m.run.mockResolvedValue({ ...run, promptText });
		expect(await read(input)).toMatchObject({
			loopRequirements: { state: "unavailable" },
			promptText: null,
		});
		expect(m.story).not.toHaveBeenCalled();
	},
);

it.each([
	{ title: "Changed", acceptanceCriteria: "x".repeat(2001) },
	{ description: "x".repeat(60001), acceptanceCriteria: "Changed criterion" },
])(
	"still checks both sections after an edit exceeds one limit %#",
	async (edit) => {
		m.story.mockResolvedValue({ ...story, ...edit });
		expect(await read(input)).toMatchObject({
			loopRequirements: { changed: ["story", "criteria"] },
		});
	},
);
it("uses the selected task as the starting point and accepts large escaped requests", async () => {
	const tasks = [
		{ id: "first", identifier: "T1", title: "Other", description: null },
		{ id: "second", identifier: "T2", title: "Focus", description: null },
	];
	const current = { ...story, description: "\u0001".repeat(40000), tasks };
	const { buildLoopRequest } = await import(
		"@repo/temporal/coding-execution"
	);
	const saved = buildLoopRequest(current, {
		codingRunId: id,
		storyId,
		projectId,
		storyTaskId: "second",
		repositoryOwner: "example-org",
		repositoryName: "example-repo",
		gates: [],
	});
	if (!saved.ok) {
		throw new Error(saved.reason);
	}
	const promptText = JSON.stringify(saved.body);
	expect(promptText.length).toBeGreaterThan(200000);
	m.run.mockResolvedValue({ ...run, storyTaskId: "second", promptText });
	m.story.mockResolvedValue(current);
	expect(await read(input)).toMatchObject({
		loopRequirements: { changed: [] },
	});
	m.story.mockResolvedValue({ ...current, tasks: tasks.slice(0, 1) });
	expect(await read(input)).toMatchObject({
		loopRequirements: { changed: ["story"] },
	});
});
it("checks server kind and visibility on both sides of legacy and current reads", async () => {
	m.run.mockResolvedValueOnce({ ...run, promptText: null });
	m.server.mockResolvedValueOnce(null);
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(m.server).toHaveBeenCalledWith(
		expect.objectContaining({
			where: {
				projectId,
				kind: "FABRIC_LOOP",
				id: server.id,
				OR: [{ userId: "actor" }, { scope: "TEAM" }],
			},
		}),
	);
	expect(m.story).not.toHaveBeenCalled();
	m.server.mockResolvedValueOnce(server).mockResolvedValueOnce(null);
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(m.story).toHaveBeenCalledTimes(1);
});
it("requires story permission in addition to the run read", async () => {
	m.permission.mockImplementation(async (_project, _actor, permission) => {
		if (permission === "read-story") {
			throw new ORPCError("FORBIDDEN");
		}
	});
	await expect(read(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(m.story).not.toHaveBeenCalled();
});
it.each([
	{ provider: "BACKGROUND_AGENTS" },
	{ providerSessionId: null },
	{ organizationId: null },
	{ organizationId: "another" },
])("refuses ineligible runs %#", async (fields) => {
	m.run.mockResolvedValue({ ...run, ...fields });
	await expect(read(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(await read({ id })).not.toHaveProperty("loopRequirements");
	expect(m.story).not.toHaveBeenCalled();
});
it("never reports current for repeated decision identities or unavailable sources", async () => {
	const contextSnapshot = {
		...body.contextSnapshot,
		sources: [source, { ...source, ref: "ADR-01.v2" }],
	};
	m.run.mockResolvedValueOnce({
		...run,
		promptText: JSON.stringify({ ...body, contextSnapshot }),
	});
	expect(await read(input)).toMatchObject({
		loopRequirements: { state: "unavailable" },
	});
	m.sources.mockResolvedValueOnce(null);
	expect(await read(input)).toMatchObject({
		loopRequirements: { state: "unavailable" },
	});
});
it("reports a changed stack against today's join with planned marking off (Fizzy #2188)", async () => {
	m.story.mockResolvedValue({ ...story, project: { techStack: ["Go"] } });
	expect(await read(input)).toMatchObject({
		loopRequirements: { changed: ["stack"] },
	});
});
it("compares a marked stack snapshot with the same marked join, using the project row's organization (Fizzy #2188)", async () => {
	const marked = `React, Kubernetes ${OVERVIEW_PLANNED_MARKER}`;
	m.run.mockResolvedValue({
		...run,
		promptText: JSON.stringify({
			...body,
			contextSnapshot: {
				...body.contextSnapshot,
				sources: [{ ...stack, text: marked }, source],
			},
		}),
	});
	m.story.mockResolvedValue({
		...story,
		project: {
			techStack: ["React", "Kubernetes"],
			organizationId: "row-org",
		},
	});
	m.markPlanned.mockImplementation(
		async (fields: { techStack: string[] }) => ({
			...fields,
			techStack: fields.techStack.map((tech) =>
				tech === "Kubernetes"
					? `${tech} ${OVERVIEW_PLANNED_MARKER}`
					: tech,
			),
		}),
	);
	expect(await read(input)).toMatchObject({
		loopRequirements: { state: "checked", changed: [] },
	});
	expect(m.markPlanned).toHaveBeenCalledWith(
		expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
		{ projectId, organizationId: "row-org" },
	);
});
it("treats a marked stack snapshot from loopContextSources as unchanged (Fizzy #2188)", async () => {
	const { loopContextSources } = await vi.importActual<
		typeof import("../../../../temporal/src/lib/coding-execution/loop-context")
	>("../../../../temporal/src/lib/coding-execution/loop-context");
	m.story.mockResolvedValue({
		...story,
		sourceMeetingTranscriptId: null,
		project: {
			techStack: ["React", "Kubernetes"],
			organizationId: "row-org",
		},
	});
	m.markPlanned.mockImplementation(
		async (fields: { techStack: string[] }) => ({
			...fields,
			techStack: fields.techStack.map((tech) =>
				tech === "Kubernetes"
					? `${tech} ${OVERVIEW_PLANNED_MARKER}`
					: tech,
			),
		}),
	);
	const sources = await loopContextSources(
		projectId,
		storyId,
		"org",
		"actor",
	);
	expect(sources).toEqual([
		{
			kind: "stack",
			ref: "tech-stack",
			text: `React, Kubernetes ${OVERVIEW_PLANNED_MARKER}`,
		},
	]);
	m.run.mockResolvedValue({
		...run,
		promptText: JSON.stringify({
			...body,
			contextSnapshot: { ...body.contextSnapshot, sources },
		}),
	});
	expect(await read(input)).toMatchObject({
		loopRequirements: { state: "checked", changed: [] },
	});
});

it("compares the story prefix exactly and ignores only the recorded revision suffix", async () => {
	const revised = {
		...run,
		providerMetadata: {
			...run.providerMetadata,
			revisionOf: { requirementsLength: body.description.length },
		},
		promptText: JSON.stringify({
			...body,
			description: `${body.description}\n\n## Revision request\n\nPreserve commas`,
		}),
	};
	m.run.mockResolvedValue(revised);
	expect(await read(input)).toMatchObject({
		loopRequirements: { state: "checked", changed: [] },
	});
	m.story.mockResolvedValue({ ...story, description: "Add headers" });
	expect(await read(input)).toMatchObject({
		loopRequirements: { changed: ["story"] },
	});
	m.run.mockResolvedValue({ ...revised, promptText: run.promptText });
	expect(await read(input)).toMatchObject({
		loopRequirements: { state: "unavailable" },
	});
});
