import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({ access: vi.fn(), connections: vi.fn() }));
vi.mock("@repo/database", () => ({
	hasProjectAccess: f.access,
	db: { projectRemoteAgentServer: { findMany: f.connections } },
}));

import { publicCodingRuns, withLoopDecisionNotesFor } from "../lib/public-run";

const run = {
	id: "example-run",
	projectId: "example-project",
	status: "RUNNING",
	providerSessionId: "private-session-id",
	externalUrl: "https://private.example.com",
	workingDirectory: "/example-private-worktree",
	providerMetadata: {
		executionRuntime: "fabric-agent-server",
		executionTarget: {
			connectionId: "example-connection",
			url: "https://private.example.com",
		},
	},
	events: [{ payload: "private runtime details" }],
	pullRequestUrl: "https://github.com/example-org/example-repo/pull/1",
};
beforeEach(() => {
	vi.clearAllMocks();
	f.access.mockResolvedValue(true);
	f.connections.mockResolvedValue([]);
});
it("shares task progress and PRs while withholding another owner's private runtime details", async () => {
	const [result] = await publicCodingRuns([run], "example-teammate");
	expect(result).toMatchObject({
		status: "RUNNING",
		pullRequestUrl: run.pullRequestUrl,
		providerSessionId: null,
		events: [],
		providerMetadata: { privateSession: true },
	});
	expect(JSON.stringify(result)).not.toContain("private.example.com");
	expect(JSON.stringify(result)).not.toContain("private-session-id");
	expect(JSON.stringify(result)).not.toContain("private runtime details");
});
it("withholds a private Loop run's evidence from another member", async () => {
	const loopRun = {
		...run,
		provider: "LOOP",
		loopEvidence: {
			summary: { verified: 1, total: 1 },
			findings: [{ evidence: "private finding" }],
		},
	};
	const [result] = await publicCodingRuns([loopRun], "example-teammate");
	expect(result).toMatchObject({ loopEvidence: null });
	expect(JSON.stringify(result)).not.toContain("private finding");
	f.connections.mockResolvedValue([
		{ id: "example-connection", projectId: run.projectId },
	]);
	expect((await publicCodingRuns([loopRun], "example-owner"))[0]).toBe(
		loopRun,
	);
});
it("preserves the actual runtime projection for the owner or authorized team connection", async () => {
	f.connections.mockResolvedValue([
		{ id: "example-connection", projectId: run.projectId },
	]);
	expect((await publicCodingRuns([run], "example-owner"))[0]).toBe(run);
});
it("refuses project outsiders before loading any connection metadata", async () => {
	f.access.mockResolvedValue(false);
	await expect(
		publicCodingRuns([run], "example-outsider"),
	).rejects.toMatchObject({ code: "NOT_FOUND" });
	expect(f.connections).not.toHaveBeenCalled();
});

it("keeps a Loop run marked as one when its private server is withheld", async () => {
	const [result] = await publicCodingRuns(
		[{ ...run, provider: "LOOP" }],
		"example-teammate",
	);
	expect(result?.providerMetadata).toEqual({
		executionRuntime: "fabric-loop",
		privateSession: true,
	});
});

it("shows a plan answer's note only to its author and the run's starter", () => {
	const loopRun = {
		userId: "example-starter",
		events: [
			{
				eventType: "loop_decision",
				payloadJson: {
					state: "sent",
					decision: "revise",
					note: "Keep the old endpoint.",
					noteDigest: "example-digest",
					actorId: "example-author",
				},
			},
			{ eventType: "status_change", payloadJson: { note: "unrelated" } },
		],
	};
	const forOthers = withLoopDecisionNotesFor(loopRun, "example-teammate");
	expect(forOthers.events[0]?.payloadJson).toEqual({
		state: "sent",
		decision: "revise",
		actorId: "example-author",
	});
	expect(forOthers.events[1]).toBe(loopRun.events[1]);
	for (const reader of ["example-author", "example-starter"]) {
		expect(
			withLoopDecisionNotesFor(loopRun, reader).events[0]?.payloadJson,
		).toEqual({
			state: "sent",
			decision: "revise",
			note: "Keep the old endpoint.",
			actorId: "example-author",
		});
	}
});

it("keeps pinned Loop bodies off private, team and historical projections", async () => {
	const task = { ...run, provider: "LOOP", promptText: "selected decision" };
	for (const visible of [
		[],
		[{ id: "example-connection", projectId: run.projectId }],
	]) {
		f.connections.mockResolvedValue(visible);
		const result = await publicCodingRuns(
			[task, { ...task, providerMetadata: {} }],
			"user",
		);
		expect(result.map((r) => r.promptText)).toEqual([null, null]);
	}
	expect(
		(await publicCodingRuns([{ ...task, providerMetadata: {} }], "user"))[0]
			?.promptText,
	).toBeNull();
	expect(task.promptText).toBe("selected decision");
});
it("only labels a Loop server shared within its own project", async () => {
	const server = {
		id: "example-connection",
		projectId: run.projectId,
		scope: "TEAM",
		kind: "FABRIC_LOOP",
	};
	const loop = {
		...run,
		provider: "LOOP",
		loopEvidence: { head: "example" },
	};
	for (const row of [
		server,
		{ ...server, scope: "PRIVATE" },
		{ ...server, kind: "OTHER" },
		{ ...server, projectId: "another" },
	]) {
		f.connections.mockResolvedValueOnce([row]);
		const [result] = await publicCodingRuns([loop], "owner");
		if (row === server) {
			expect(result).toMatchObject({ loopSharedRun: true });
		} else {
			expect(result).not.toHaveProperty("loopSharedRun");
		}
		if (row.projectId !== run.projectId) {
			expect(result).toMatchObject({ loopEvidence: null });
		}
	}
});
