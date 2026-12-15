import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AuthError,
	NetworkError,
	RateLimitError,
	SessionValidationError,
} from "../src/lib/coding-execution/errors";
import {
	LoopClient,
	LoopCredentialUnavailable,
	LoopItemUnavailable,
	loopItemSchema,
	loopStatusRefusal,
	loopSubmissionRefusal,
	resolveLoopToken,
} from "../src/lib/coding-execution/loop-client";
import {
	buildLoopRequest,
	loopExternalUrl,
	truncateTitle,
} from "../src/lib/coding-execution/loop-request";

import {
	deliveryProblem,
	loopPullRequestFor,
} from "../src/lib/coding-execution/loop-run-state";

vi.mock("../src/lib/lifecycle-dispatcher", () => ({
	dispatchLifecycleEvent: vi.fn(),
}));

const f = vi.hoisted(() => ({
	binding: vi.fn(),
	resolve: vi.fn(),
	enqueue: vi.fn(),
	take: vi.fn(),
	drop: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getLoopServerBinding: f.binding,
	isLoopRelayOrigin: (url: string) =>
		new URL(url).origin === "https://loop-relay.invalid",
	enqueueLoopRelayRequest: f.enqueue,
	takeLoopRelayAnswer: f.take,
	dropLoopRelayRequest: f.drop,
}));
vi.mock("@repo/utils", () => ({
	encryptApiKey: (text: string) => `enc:${text}`,
	decryptApiKey: (text: string) => text.replace(/^enc:/, ""),
}));
vi.mock("@repo/integrations/credential-manager", () => ({
	resolveCredential: f.resolve,
}));
vi.mock("@repo/utils/agent-endpoint", () => ({
	fetchAgentEndpoint: vi.fn(),
}));

const item = {
	id: "item-1",
	title: "Example",
	repo: "example-org/example-repo",
	state: "planned",
	revision: 3,
	checkpoint: { id: "cp-1", stage: "plan", since: "2026-12-08T00:00:00Z" },
	pullRequest: null,
	somethingNew: { ignored: true },
};

function reply(status: number, body?: unknown) {
	return new Response(body === undefined ? null : JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

function clientWith(...responses: Response[]) {
	const fetchImpl = vi.fn();
	for (const response of responses) {
		fetchImpl.mockResolvedValueOnce(response);
	}
	return {
		client: new LoopClient(
			"https://loop.example.com",
			"fab_example",
			fetchImpl,
		),
		fetchImpl,
	};
}

describe("LoopClient", () => {
	it("sends the token as a bearer, refuses redirects and keys a submit by the run", async () => {
		const { client, fetchImpl } = clientWith(reply(201, item));
		await client.submit(
			{
				title: "t",
				description: "d",
				repo: "example-org/example-repo",
				criteria: [],
				gates: ["plan"],
				external: {
					system: "fabric",
					runId: "run-1",
					storyId: "s",
					projectId: "p",
				},
			},
			"run-1",
		);
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://loop.example.com/api/fabric/v1/loop/items");
		expect(init.headers.Authorization).toBe("Bearer fab_example");
		expect(init.headers["Idempotency-Key"]).toBe("run-1");
		expect(init.redirect).toBe("error");
	});

	it("reads a finished item whose pull request is the Loop's local record (number 0)", async () => {
		// As a Loop with a folder remote answered in the live test: a branch,
		// not a GitHub pull request. The run must still learn the item is done.
		const local = {
			...item,
			state: "done",
			checkpoint: null,
			pullRequest: {
				number: 0,
				url: "branch:fabric-loop/FL-1",
				branch: "fabric-loop/FL-1",
				head: "ea1517f965699ca52b62f50095c3b623d7c38188",
			},
		};
		const { client } = clientWith(reply(200, local));
		await expect(client.read("item-1")).resolves.toMatchObject({
			state: "done",
			pullRequest: { number: 0, url: "branch:fabric-loop/FL-1" },
		});
	});

	it("reads an item whose display-only fields are malformed, as if they were absent", async () => {
		const odd = {
			...item,
			pullRequest: { number: "seven", url: 7 },
			criteria: "all of them",
			risk: "extreme",
			fileScope: [1, 2],
			parts: [{ title: 3 }],
			part: -1,
			unmet: "x",
		};
		const { client } = clientWith(reply(200, odd));
		const read = await client.read("item-1");
		expect(read).toMatchObject({
			id: "item-1",
			state: "planned",
			revision: 3,
		});
		expect(read.pullRequest ?? null).toBeNull();
		expect(read.criteria ?? null).toBeNull();
		expect(read.risk ?? null).toBeNull();
		expect(read.fileScope).toBeUndefined();
		expect(read.parts).toBeUndefined();
		expect(read.part).toBeUndefined();
		expect(read.unmet).toBeUndefined();
	});

	it("keeps typed progress and drops malformed progress alone", async () => {
		const recovery = {
			executionId: "x",
			role: "builder",
			heartbeatAt: 55,
			fallback: true,
		};
		for (const value of [recovery, { ...recovery, heartbeatAt: "bad" }]) {
			const { client } = clientWith(
				reply(200, { ...item, recovery: value }),
			);
			expect((await client.read("item-1")).recovery).toEqual(
				value === recovery ? recovery : undefined,
			);
		}
	});
	it("reads an item's evidence fail-open: an unreadable entry is dropped, never the rest, and a bad record never the item", async () => {
		const evidence = {
			v: 1,
			head: "abc",
			criteria: [
				{ id: "AC-1", status: "verified", why: "the test checks it" },
				{ id: "AC-2", status: "someday" },
			],
			requirements: [],
			tests: ["a.test.ts"],
			checks: [{ name: "tests", ok: true }],
			findings: [
				{
					source: "reviewer",
					severity: "high",
					kind: "requirement",
					where: "a.ts",
					evidence: "x",
					state: "fixed",
					head: "h0",
				},
				{
					source: "reviewer",
					severity: "high",
					kind: "requirement",
					where: "a.ts",
					evidence: "y",
					state: "wontfix",
					head: "h0",
				},
			],
			builtBy: ["model-a"],
			summary: { verified: 1, total: 2 },
		};
		const { client } = clientWith(reply(200, { ...item, evidence }));
		const read = await client.read("item-1");
		expect(read.evidence?.criteria.map((entry) => entry.id)).toEqual([
			"AC-1",
		]);
		expect(read.evidence?.findings.map((entry) => entry.evidence)).toEqual([
			"x",
		]);
		expect(read.evidence?.summary).toEqual({ verified: 1, total: 2 });
		const bad = clientWith(reply(200, { ...item, evidence: { v: 2 } }));
		const readBad = await bad.client.read("item-1");
		expect(readBad.evidence).toBeUndefined();
		expect(readBad.revision).toBe(3);
	});

	it("still refuses an item whose state, revision or checkpoint can't be read", async () => {
		for (const broken of [
			{ ...item, state: "merging" },
			{ ...item, revision: -1 },
			{ ...item, checkpoint: { id: "" } },
		]) {
			const { client } = clientWith(reply(200, broken));
			await expect(client.read("item-1")).rejects.toThrow(
				"doesn't understand",
			);
		}
	});

	it("ignores unknown fields but refuses an item missing a required one", async () => {
		const ok = clientWith(reply(200, item));
		await expect(ok.client.read("item-1")).resolves.toMatchObject({
			id: "item-1",
			revision: 3,
		});
		const { revision: _r, ...missing } = item;
		const bad = clientWith(reply(200, missing));
		await expect(bad.client.read("item-1")).rejects.toThrow(
			"doesn't understand",
		);
	});

	it.each([
		[400, SessionValidationError],
		[413, SessionValidationError],
		[401, AuthError],
		[403, AuthError],
		[404, LoopItemUnavailable],
		[429, RateLimitError],
		[503, NetworkError],
		[500, NetworkError],
	])("maps a read's %i", async (status, type) => {
		const { client } = clientWith(reply(status, { code: "X" }));
		await expect(client.read("item-1")).rejects.toBeInstanceOf(type);
	});

	it("keeps readiness errors even when a server reports bad capacity", async () => {
		const { client } = clientWith(
			reply(200, {
				ready: false,
				capacity: { available: 8, limit: 4 },
				checks: [{ id: "enabled", status: "error" }],
			}),
		);
		expect(await client.readiness("acme/app")).toMatchObject({
			ready: false,
			checks: [{ status: "error" }],
			capacity: undefined,
		});
	});
	it("reads readiness for one repository fail-open, and null from a server that doesn't answer it", async () => {
		const { client, fetchImpl } = clientWith(
			reply(200, {
				ready: false,
				checks: [
					{
						id: "agents:builder",
						status: "error",
						code: "role-unusable",
						title: "Builder",
						detail: "no agent",
						fix: "sign in",
					},
					{
						id: "future",
						status: "unknown-status",
						title: "x",
						detail: "x",
					},
					{
						id: "x:y",
						status: "warning",
						code: "new-code",
						title: 3,
						detail: "kept",
					},
				],
			}),
			reply(404, { code: "NOT_FOUND" }),
		);
		const answer = await client.readiness("acme/app");
		expect(fetchImpl.mock.calls[0]?.[0]).toBe(
			"https://loop.example.com/api/fabric/v1/loop/readiness?repo=acme%2Fapp",
		);
		expect(answer?.ready).toBe(false);
		// an entry it can't read is left out; an unknown id or code is kept as it came
		expect(answer?.checks.map((check) => [check.id, check.code])).toEqual([
			["agents:builder", "role-unusable"],
			["x:y", "new-code"],
		]);
		expect(await client.readiness()).toBeNull();
	});

	it("gives a refused token's problem code as problemCode, its code staying AUTH_FAILED", async () => {
		const { client } = clientWith(
			reply(403, { code: "REPO_DENIED", detail: "no" }),
		);
		const error = await client
			.readiness("acme/app")
			.catch((thrown) => thrown);
		expect(error).toBeInstanceOf(AuthError);
		expect(error).toMatchObject({
			code: "AUTH_FAILED",
			problemCode: "REPO_DENIED",
		});
	});

	it("maps a network failure to a retryable NetworkError without the token", async () => {
		const fetchImpl = vi
			.fn()
			.mockRejectedValue(new Error("socket hang up"));
		const client = new LoopClient(
			"https://loop.example.com",
			"fab_secret",
			fetchImpl,
		);
		const error = await client.read("x").catch((e) => e);
		expect(error).toBeInstanceOf(NetworkError);
		expect(String(error.message)).not.toContain("fab_secret");
	});

	it("answers a checkpoint: sent, stale, refused", async () => {
		const sent = clientWith(reply(200, { ...item, checkpoint: null }));
		await expect(
			sent.client.decide("item-1", "cp-1", "approve"),
		).resolves.toMatchObject({ outcome: "sent" });

		const stale = clientWith(reply(409, { code: "CHECKPOINT_STALE" }));
		await expect(
			stale.client.decide("item-1", "cp-1", "approve"),
		).resolves.toEqual({ outcome: "stale" });

		const refused = clientWith(reply(403, { code: "SCOPE_DENIED" }));
		await expect(
			refused.client.decide("item-1", "cp-1", "approve"),
		).resolves.toMatchObject({ outcome: "refused" });

		const other = clientWith(reply(403, { code: "LOOP_DISABLED" }));
		await expect(
			other.client.decide("item-1", "cp-1", "approve"),
		).rejects.toBeInstanceOf(AuthError);

		const conflict = clientWith(reply(409, { code: "PLAN_ALREADY_BUILT" }));
		await expect(
			conflict.client.decide("item-1", "cp-1", "approve"),
		).rejects.toThrow("PLAN_ALREADY_BUILT");
	});

	it("cancels: stopped, already cancelled, refused when finished, and a 404 is never proof", async () => {
		const stopped = clientWith(
			reply(200, {
				item: { ...item, state: "cancelled" },
				stopped: false,
			}),
		);
		await expect(stopped.client.cancel("item-1")).resolves.toMatchObject({
			outcome: "cancelled",
			stopped: false,
		});
		const already = clientWith(
			reply(200, { item: { ...item, state: "cancelled" } }),
		);
		await expect(already.client.cancel("item-1")).resolves.toMatchObject({
			outcome: "cancelled",
			stopped: true,
		});
		const done = clientWith(reply(409, { code: "CONFLICT" }));
		await expect(done.client.cancel("item-1")).resolves.toEqual({
			outcome: "refused",
		});
		const gone = clientWith(reply(404, { code: "NOT_FOUND" }));
		await expect(gone.client.cancel("item-1")).rejects.toBeInstanceOf(
			LoopItemUnavailable,
		);
	});
});

it("accepts judgement-only and checked evidence and drops an unreadable plan without losing the item", () => {
	const criteria = [
		{
			id: "AC-1",
			text: "Exports",
			checks: [{ command: "bun test", cwd: "web", timeoutSeconds: 30 }],
		},
	];
	const proof = [
		{ id: "AC-1", status: "verified", checks: [{ ok: true, tail: "ok" }] },
		{ id: "AC-2", status: "judged" },
	];
	const parsed = loopItemSchema.parse({
		...item,
		criteria,
		evidence: {
			v: 1,
			head: "h",
			criteria: proof,
			summary: { verified: 1, total: 2 },
		},
	});
	expect(parsed.criteria).toEqual(criteria);
	expect(parsed.evidence?.criteria).toEqual(proof);
	expect(
		loopItemSchema.parse({
			...item,
			criteria: [{ id: "AC-1", text: "X", checks: [{}] }],
		}).criteria,
	).toBeNull();
});
describe("loopStatusRefusal", () => {
	const caps = {
		api: 1,
		gates: ["plan"],
		cancel: true,
		github: "app" as const,
	};
	it("accepts an app-mode Loop with plan gates and cancel", () => {
		expect(loopStatusRefusal({ capabilities: caps }, false)).toBeNull();
		expect(loopSubmissionRefusal({ capabilities: caps })).toMatch(
			/acceptance checks/,
		);
		expect(
			loopSubmissionRefusal({
				capabilities: { ...caps, criterionChecks: 1 },
			}),
		).toBeNull();
	});
	it.each([
		{ api: 2 },
		{ gates: [] },
		{ cancel: false },
		{ github: null },
		{ github: "token" as const },
	])("refuses %j", (change) => {
		expect(
			loopStatusRefusal({ capabilities: { ...caps, ...change } }, false),
		).not.toBeNull();
	});
	it("allows token mode only when the deployment allows it", () => {
		expect(
			loopStatusRefusal(
				{ capabilities: { ...caps, github: "token" } },
				true,
			),
		).toBeNull();
	});
});

describe("resolveLoopToken", () => {
	const target = {
		kind: "FABRIC_LOOP" as const,
		connectionId: "c",
		projectId: "p",
		organizationId: "example-org",
		userId: "u",
		url: "https://loop.example.com",
	};
	beforeEach(() => {
		f.binding.mockReset();
		f.resolve.mockReset();
	});

	it("resolves a PRIVATE server's token as its starter, origin-bound", async () => {
		f.binding.mockResolvedValue({ credentialId: "cred", scope: "PRIVATE" });
		f.resolve.mockResolvedValue({ ok: true, value: { token: "fab_x" } });
		await expect(resolveLoopToken(target)).resolves.toBe("fab_x");
		expect(f.resolve).toHaveBeenCalledWith({
			credentialId: "cred",
			actor: {
				type: "user",
				organizationId: "example-org",
				userId: "u",
				canManageOrganizationIntegrations: false,
			},
			requirement: {
				provider: "CUSTOM",
				kinds: ["API_KEY"],
				origin: "https://loop.example.com",
			},
		});
	});

	it("resolves a TEAM server's token as the organization", async () => {
		f.binding.mockResolvedValue({ credentialId: "cred", scope: "TEAM" });
		f.resolve.mockResolvedValue({ ok: true, value: { token: "fab_x" } });
		await resolveLoopToken(target);
		expect(f.resolve.mock.calls[0][0].actor).toEqual({
			type: "system",
			organizationId: "example-org",
		});
	});

	it("refuses a changed binding or an unusable credential as a refusal, not a crash", async () => {
		f.binding.mockRejectedValue(new Error("binding changed"));
		await expect(resolveLoopToken(target)).rejects.toBeInstanceOf(
			LoopCredentialUnavailable,
		);
		f.binding.mockResolvedValue({ credentialId: "cred", scope: "PRIVATE" });
		f.resolve.mockResolvedValue({
			ok: false,
			failure: { code: "forbidden" },
		});
		await expect(resolveLoopToken(target)).rejects.toBeInstanceOf(
			AuthError,
		);
	});

	it("passes requireActive through for submit and answers", async () => {
		f.binding.mockResolvedValue({ credentialId: "cred", scope: "PRIVATE" });
		f.resolve.mockResolvedValue({ ok: true, value: { token: "fab_x" } });
		await resolveLoopToken(target, { requireActive: true });
		expect(f.binding).toHaveBeenCalledWith(target, true);
	});
});

describe("buildLoopRequest", () => {
	const story = {
		identifier: "FAB-1",
		title: "Add export",
		description: "Users export reports.",
		acceptanceCriteria: "- Exports CSV\n- Exports **PDF**",
		tasks: [
			{
				id: "t1",
				identifier: "T-1",
				title: "Backend",
				description: null,
			},
			{ id: "t2", identifier: "T-2", title: "UI", description: "Button" },
		],
	};
	const run = {
		codingRunId: "run-1",
		storyId: "s",
		projectId: "p",
		repositoryOwner: "Example-Org",
		repositoryName: "Repo",
		gates: ["plan"] as const,
		runUrl: "https://app.example.com/runs/run-1",
	};

	it("sends the story, its criteria separately and no push instructions", () => {
		const result = buildLoopRequest(story, run);
		if (!result.ok) {
			throw new Error(result.reason);
		}
		expect(result.body.repo).toBe("example-org/repo");
		expect(result.body.criteria).toEqual(["Exports CSV", "Exports PDF"]);
		expect(result.body.description).not.toContain("Exports CSV");
		expect(result.body.description).not.toMatch(/push|pull request/i);
		expect(result.body.external).toEqual({
			system: "fabric",
			runId: "run-1",
			storyId: "s",
			projectId: "p",
			url: "https://app.example.com/runs/run-1",
		});
	});

	it("starts with the focused task", () => {
		const result = buildLoopRequest(story, { ...run, storyTaskId: "t2" });
		if (!result.ok) {
			throw new Error(result.reason);
		}
		expect(result.body.description.indexOf("T-2")).toBeLessThan(
			result.body.description.indexOf("T-1"),
		);
	});

	it("refuses more than 50 criteria, a long criterion and a long description", () => {
		const many = Array.from({ length: 51 }, (_, i) => `- c${i}`).join("\n");
		expect(
			buildLoopRequest({ ...story, acceptanceCriteria: many }, run),
		).toMatchObject({ ok: false });
		expect(
			buildLoopRequest(
				{ ...story, acceptanceCriteria: `- ${"x".repeat(2001)}` },
				run,
			),
		).toMatchObject({ ok: false, reason: expect.stringContaining("1") });
		expect(
			buildLoopRequest(
				{ ...story, description: "y".repeat(60_001) },
				run,
			),
		).toMatchObject({ ok: false });
	});

	it("allows no criteria", () => {
		const result = buildLoopRequest(
			{ ...story, acceptanceCriteria: null },
			run,
		);
		expect(result).toMatchObject({ ok: true, body: { criteria: [] } });
	});

	it("cuts a long title at a word with an ellipsis", () => {
		const title = truncateTitle(`${"word ".repeat(60)}end`);
		expect(title.length).toBeLessThanOrEqual(200);
		expect(title.endsWith("…")).toBe(true);
		expect(title).not.toMatch(/wor…$/);
	});

	it.each([
		"http://localhost:3000/x",
		"https://user:pw@app.example.com/x",
		`https://app.example.com/${"a".repeat(2001)}`,
		"not a url",
	])("leaves out the run url %s", (url) => {
		expect(loopExternalUrl(url)).toBeNull();
	});
});

describe("a Loop server without a public address", () => {
	const target = {
		kind: "FABRIC_LOOP" as const,
		url: "https://loop-relay.invalid",
		connectionId: "example-connection",
		projectId: "example-project",
		organizationId: "example-org",
		userId: "example-user",
	};

	beforeEach(() => {
		vi.clearAllMocks();
		f.binding.mockResolvedValue({
			credentialId: "example-credential",
			scope: "TEAM",
			ownerId: "example-owner",
			isActive: true,
		});
		f.resolve.mockResolvedValue({
			ok: true,
			value: { token: "fab_example_token_000000000000" },
		});
		f.enqueue.mockResolvedValue("relay-1");
		f.drop.mockResolvedValue(undefined);
		vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "true");
	});
	afterEach(() => vi.unstubAllEnvs());

	it("fails at once, never queueing, once the server is disconnected or the Loop is off: nothing would collect it (Gemini 4 Neon review, phase 3 round 1)", async () => {
		f.binding.mockResolvedValueOnce({
			credentialId: "example-credential",
			scope: "TEAM",
			ownerId: "example-owner",
			isActive: false,
		});
		await expect(
			LoopClient.forTarget(target, { requireActive: false }),
		).rejects.toBeInstanceOf(LoopCredentialUnavailable);
		vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "false");
		await expect(LoopClient.forTarget(target)).rejects.toBeInstanceOf(
			LoopCredentialUnavailable,
		);
		expect(f.enqueue).not.toHaveBeenCalled();
	});

	it("is asked through the relay, the token in the queued (encrypted) request, and never at its .invalid address", async () => {
		f.take.mockResolvedValueOnce(null).mockResolvedValueOnce({
			status: 200,
			response: `enc:${JSON.stringify({ body: JSON.stringify(item) })}`,
		});
		const client = await LoopClient.forTarget(target);
		const read = await client.read("item-1");
		expect(read.id).toBe("item-1");
		const [connection, encrypted] = f.enqueue.mock.calls[0] ?? [];
		expect(connection).toEqual({
			connectionId: "example-connection",
			projectId: "example-project",
			userId: "example-owner",
			scope: "TEAM",
		});
		expect(String(encrypted).startsWith("enc:")).toBe(true);
		const queued = JSON.parse(String(encrypted).slice(4));
		expect(queued).toMatchObject({
			method: "GET",
			path: "/api/fabric/v1/loop/items/item-1",
		});
		expect(queued.headers.authorization).toBe(
			"Bearer fab_example_token_000000000000",
		);
		const { fetchAgentEndpoint } = await import(
			"@repo/utils/agent-endpoint"
		);
		expect(fetchAgentEndpoint).not.toHaveBeenCalled();
	});

	it("gives up when the server does not answer, drops the request, and says so as a network error (retried)", async () => {
		f.take.mockResolvedValue(null);
		vi.useFakeTimers();
		try {
			const client = await LoopClient.forTarget(target);
			const pending = client.read("item-1").catch((error) => error);
			await vi.advanceTimersByTimeAsync(25_000);
			const error = await pending;
			expect(error).toBeInstanceOf(NetworkError);
			expect(f.drop).toHaveBeenCalledWith("relay-1");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("the portal delivery contract", () => {
	const head = "a".repeat(40);
	const external = {
		system: "fabric",
		projectId: "p",
		storyId: "s",
		runId: "r",
	};
	const request = {
		repo: "acme/app",
		title: "Export",
		description: "Export a report",
		criteria: ["Exports"],
		external,
		gates: [],
	};
	const done = loopItemSchema.parse({
		id: "FL-1",
		repo: request.repo,
		state: "done",
		revision: 10,
		external,
		pullRequest: {
			number: 1,
			url: "https://github.com/acme/app/pull/1",
			head,
		},
		criteria: [
			{
				id: "AC-1",
				text: "Exports",
				checks: [{ command: "bun test", cwd: ".", timeoutSeconds: 60 }],
			},
		],
		evidence: {
			v: 1,
			head,
			criteria: [
				{ id: "AC-1", status: "verified", checks: [{ ok: true }] },
			],
			summary: { verified: 1, total: 1 },
		},
	});
	it("requires matching delegation, PR and per-criterion results even with a positive summary", () => {
		const prompt = JSON.stringify(request);
		expect(loopPullRequestFor(done, "ACME", "app")?.number).toBe(1);
		expect(deliveryProblem(done, true, prompt)).toBeNull();
		expect(deliveryProblem(done, false, prompt)).toBeTruthy();
		for (const change of [
			{ external: { ...external, storyId: "different" } },
			{ repo: "other/app" },
			{ gates: ["plan"] },
			{ criteria: null },
			{ evidence: { ...done.evidence, head: "b".repeat(40) } },
			{
				evidence: {
					...done.evidence,
					criteria: [
						{
							id: "AC-1",
							status: "verified",
							checks: [{ ok: false }],
						},
					],
				},
			},
			{
				evidence: {
					...done.evidence,
					criteria: [{ id: "AC-1", status: "verified" }],
				},
			},
		]) {
			expect(
				deliveryProblem(
					loopItemSchema.parse({ ...done, ...change }),
					true,
					prompt,
				),
			).toBeTruthy();
		}
	});
	it("allows judgement only for the pinned approval mode and preserves older jobs", () => {
		const judged = loopItemSchema.parse({
			...done,
			gates: ["plan"],
			criteria: [{ id: "AC-1", text: "Readable" }],
			evidence: {
				...done.evidence,
				criteria: [{ id: "AC-1", status: "judged", checks: [] }],
				summary: { verified: 0, total: 1 },
			},
		});
		expect(
			deliveryProblem(
				judged,
				true,
				JSON.stringify({ ...request, gates: ["plan"] }),
			),
		).toBeNull();
		expect(
			deliveryProblem(
				{ ...judged, gates: [] },
				true,
				JSON.stringify(request),
			),
		).toBeTruthy();
		expect(
			deliveryProblem({ ...judged, pullRequest: null }, false, null),
		).toBeNull();
	});
});

it("keeps a PR if its optional build base or attempt history cannot be read", () => {
	const pr = {
		number: 7,
		url: "https://github.com/example-org/example-repo/pull/7",
		head: "b".repeat(40),
	};
	for (const base of [undefined, "main", "abc"]) {
		const parsed = loopItemSchema.parse({
			...item,
			pullRequest: { ...pr, base },
			attempts: [{ role: "unknown" }],
		});
		expect(parsed.pullRequest).toMatchObject(pr);
		expect(parsed.pullRequest?.base).toBeUndefined();
		expect(parsed.attempts).toBeUndefined();
	}
	const attempt = {
		number: 1,
		role: "planner",
		state: "succeeded",
		durationMs: 4200,
		fallback: false,
	};
	const parsed = loopItemSchema.parse({
		...item,
		pullRequest: { ...pr, base: "A".repeat(40) },
		attempts: [{ ...attempt, inputs: "excluded" }],
	});
	expect(parsed.pullRequest?.base).toBe("A".repeat(40));
	expect(parsed.attempts).toEqual([attempt]);
	expect(
		loopItemSchema.parse({ ...item, attempts: Array(33).fill(attempt) })
			.attempts,
	).toBeUndefined();
});

it("keeps an optional runner check time and ignores malformed schedules", () => {
	const input = {
		id: "FL-4",
		revision: 1,
		state: "checking",
		waitingFor: "CI has not started",
	};
	expect(
		loopItemSchema.parse({ ...input, nextCheckAt: 180000 }).nextCheckAt,
	).toBe(180000);
	for (const nextCheckAt of [undefined, -1, "later", 1e20]) {
		expect(
			loopItemSchema.parse({ ...input, nextCheckAt }).nextCheckAt,
		).toBeUndefined();
	}
});
