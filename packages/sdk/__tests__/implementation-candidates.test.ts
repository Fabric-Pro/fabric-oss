import { describe, expect, it, vi } from "vitest";
import { createFabric } from "../src/index.js";

describe("implementation candidate SDK", () => {
	it("encodes the project and forwards the exact evidence revision", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(
			async () =>
				new Response(JSON.stringify({ data: { dismissed: false } }), {
					headers: { "Content-Type": "application/json" },
				}),
		);
		const client = createFabric({
			apiKey: "example-key",
			baseUrl: "https://example.com",
			fetch,
		});
		await client.projects.listImplementationCandidates("project/example", {
			org: "example-org",
		});
		expect(String(fetch.mock.calls[0][0])).toBe(
			"https://example.com/api/v1/projects/project%2Fexample/implementation-candidates?org=example-org",
		);
		const evidence = {
			mergeCommitSha: "a".repeat(40),
			mergedAt: "2026-11-20T12:00:00.123Z",
		};
		expect(
			await client.projects.dismissImplementationCandidate(
				"project/example",
				"candidate/example",
				{ ...evidence, org: "example-org" },
			),
		).toEqual({ dismissed: false });
		const [url, init] = fetch.mock.calls[1];
		expect(String(url)).toBe(
			"https://example.com/api/v1/projects/project%2Fexample/implementation-candidates/candidate%2Fexample/dismiss?org=example-org",
		);
		expect(init?.method).toBe("POST");
		expect(JSON.parse(String(init?.body))).toEqual(evidence);
	});
});
