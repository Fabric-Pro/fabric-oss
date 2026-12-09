import { beforeEach, describe, expect, it, vi } from "vitest";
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
	loopStatusRefusal,
	resolveLoopToken,
} from "../src/lib/coding-execution/loop-client";
import {
	buildLoopRequest,
	loopExternalUrl,
	truncateTitle,
} from "../src/lib/coding-execution/loop-request";

const f = vi.hoisted(() => ({ binding: vi.fn(), resolve: vi.fn() }));
vi.mock("@repo/database", () => ({ getLoopServerBinding: f.binding }));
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

describe("loopStatusRefusal", () => {
	const caps = {
		api: 1,
		gates: ["plan"],
		cancel: true,
		github: "app" as const,
	};
	it("accepts an app-mode Loop with plan gates and cancel", () => {
		expect(loopStatusRefusal({ capabilities: caps }, false)).toBeNull();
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
