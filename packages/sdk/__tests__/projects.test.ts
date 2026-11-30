import { describe, expect, it, vi } from "vitest";
import { createFabric } from "../src/index.js";

function fixture() {
	const fetch = vi.fn<typeof globalThis.fetch>(
		async () =>
			new Response(
				JSON.stringify({
					data: { id: "p1" },
				}),
				{ headers: { "Content-Type": "application/json" } },
			),
	);
	return {
		fetch,
		client: createFabric({
			apiKey: "example-key",
			baseUrl: "https://example.com",
			org: "example-org",
			fetch,
		}),
	};
}

describe("projects SDK — initiatives", () => {
	it("createFeature sends kind in the request body", async () => {
		const { client, fetch } = fixture();
		await client.projects.createFeature("p1", {
			title: "Q3",
			kind: "INITIATIVE",
		});
		expect(fetch).toHaveBeenCalledOnce();
		const [url, init] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/projects/p1/features?org=example-org",
		);
		expect(init?.method).toBe("POST");
		expect(JSON.parse(String(init?.body))).toMatchObject({
			title: "Q3",
			kind: "INITIATIVE",
		});
	});

	it("listFeatures sends kind in the query string", async () => {
		const { client, fetch } = fixture();
		await client.projects.listFeatures("p1", { kind: "INITIATIVE" });
		expect(fetch).toHaveBeenCalledOnce();
		const [url] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/projects/p1/features?kind=INITIATIVE&org=example-org",
		);
	});
});

describe("projects SDK settings search", () => {
	it("encodes the project, forwards only the query and preserves org context", async () => {
		const { client, fetch } = fixture();
		await client.projects.searchSettings(
			"project/one",
			"  invite a teammate  ",
			{
				org: "other org",
			},
		);
		const [url, init] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/projects/project%2Fone/settings/search?org=other%20org",
		);
		expect(init?.method).toBe("POST");
		expect(JSON.parse(String(init?.body))).toEqual({
			query: "  invite a teammate  ",
		});
	});

	it("never automatically repeats a metered search after a server failure", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(
			async () =>
				new Response(
					JSON.stringify({
						error: { message: "Settings search is unavailable." },
					}),
					{
						status: 503,
						headers: { "Content-Type": "application/json" },
					},
				),
		);
		const client = createFabric({
			apiKey: "example-key",
			baseUrl: "https://example.com",
			retry: { maxRetries: 3 },
			fetch,
		});
		await expect(
			client.projects.searchSettings(
				"project_example",
				"invite a teammate",
			),
		).rejects.toThrow("Settings search is unavailable.");
		expect(fetch).toHaveBeenCalledOnce();
	});
});
