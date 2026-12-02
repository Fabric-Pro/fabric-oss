/**
 * `instructions.*AiFiles*`: the v1 consolidation routes each method calls,
 * the body it sends, and that the writes are sent once.
 */
import { describe, expect, it } from "vitest";
import { createFabric, FabricError } from "../src/index.js";

interface Captured {
	url: string;
	method: string;
	body: unknown;
}

function client(response: { status?: number; body?: unknown } = {}) {
	const captured: Captured[] = [];
	const stub: typeof fetch = async (input, init) => {
		captured.push({
			url: typeof input === "string" ? input : input.toString(),
			method: init?.method ?? "GET",
			body: init?.body ? JSON.parse(init.body as string) : null,
		});
		return new Response(
			JSON.stringify(response.body ?? { data: { run: null } }),
			{
				status: response.status ?? 200,
				headers: { "Content-Type": "application/json" },
			},
		);
	};
	return {
		fabric: createFabric({
			apiKey: "fab_test_key",
			baseUrl: "https://test.fabric",
			fetch: stub,
		}),
		captured,
	};
}

const BASE =
	"https://test.fabric/api/v1/projects/proj_1/instructions/consolidation";

describe("instructions AI files", () => {
	it("reads the newest run", async () => {
		const { fabric, captured } = client();
		await expect(
			fabric.instructions.getAiFilesRun("proj_1"),
		).resolves.toEqual({ run: null });
		expect(captured[0]).toMatchObject({ method: "GET" });
		expect(captured[0]?.url.startsWith(BASE)).toBe(true);
	});

	it("previews a code repository", async () => {
		const { fabric, captured } = client();
		await fabric.instructions.previewAiFiles("proj_1", "repo_1");
		expect(captured[0]?.url.startsWith(`${BASE}/preview`)).toBe(true);
		expect(captured[0]?.body).toEqual({
			repositoryIntegrationId: "repo_1",
		});
	});

	it("starts a copy with the chosen files", async () => {
		const { fabric, captured } = client();
		await fabric.instructions.startAiFiles("proj_1", {
			repositoryIntegrationId: "repo_1",
			mode: "COPY",
			repository: {
				owner: "example-org",
				name: "example-ai-instructions",
			},
			include: ["CLAUDE.md"],
		});
		expect(captured[0]).toMatchObject({
			method: "POST",
			body: {
				repositoryIntegrationId: "repo_1",
				mode: "COPY",
				include: ["CLAUDE.md"],
			},
		});
		expect(captured[0]?.url.startsWith(BASE)).toBe(true);
	});

	it("syncs, retries and merges on their own routes", async () => {
		const { fabric, captured } = client();
		await fabric.instructions.syncAiFilesCopy("proj_1");
		await fabric.instructions.retryAiFiles("proj_1");
		await fabric.instructions.mergeAiFilesCleanupPullRequest(
			"proj_1",
			"12",
		);
		await fabric.instructions.getAiFilesCleanupPullRequest("proj_1");
		expect(captured.map((c) => [c.method, c.url.split("?")[0]])).toEqual([
			["POST", `${BASE}/sync`],
			["POST", `${BASE}/retry`],
			["POST", `${BASE}/cleanup-pull-request/merge`],
			["GET", `${BASE}/cleanup-pull-request`],
		]);
		expect(captured[2]?.body).toEqual({ pullRequestNumber: "12" });
	});

	it("sends a sync once and surfaces its refusal code", async () => {
		const { fabric, captured } = client({
			status: 503,
			body: { error: { message: "Try again." } },
		});
		await expect(
			fabric.instructions.syncAiFilesCopy("proj_1"),
		).rejects.toBeInstanceOf(FabricError);
		expect(captured).toHaveLength(1);
	});
});
