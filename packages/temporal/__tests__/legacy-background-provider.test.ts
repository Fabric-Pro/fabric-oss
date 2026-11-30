import { afterEach, describe, expect, it, vi } from "vitest";
import { LegacyBackgroundAdapter } from "../src/lib/coding-execution/legacy-background-provider";

describe("legacy background agent artifacts", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it("normalizes a legacy PR artifact and preserves other artifact types", async () => {
		vi.stubEnv("BACKGROUND_AGENTS_URL", "https://coding.example.com");
		vi.stubEnv(
			"BACKGROUND_AGENTS_INTERNAL_SECRET",
			"test-runner-secret-for-fixtures-only",
		);
		const pullRequestUrl = "https://github.com/example/fixture/pull/1";
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({ id: "session-1", status: "completed" }),
			)
			.mockResolvedValueOnce(
				Response.json({
					artifacts: [
						{
							id: "pr-1",
							type: "pr",
							url: pullRequestUrl,
							createdAt: 1,
						},
						{ id: "branch-1", type: "branch", createdAt: 2 },
					],
				}),
			);
		vi.stubGlobal("fetch", fetchMock);

		const result = await new LegacyBackgroundAdapter().getSessionStatus(
			"session-1",
		);

		expect(result.artifacts).toMatchObject([
			{ id: "pr-1", type: "pull_request", url: pullRequestUrl },
			{ id: "branch-1", type: "branch", url: null },
		]);
	});
});
