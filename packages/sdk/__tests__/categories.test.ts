/**
 * Work item category methods on ProjectsResource: the request that leaves
 * the client and what the caller gets back.
 */
import { describe, expect, it } from "vitest";
import { createFabric, type FabricClient } from "../src/index.js";

interface CapturedRequest {
	url: string;
	method: string;
	body: unknown;
}

function buildClient(data: unknown): {
	client: FabricClient;
	captured: CapturedRequest[];
} {
	const captured: CapturedRequest[] = [];
	const stub: typeof fetch = async (input, init) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.toString()
					: input.url;
		captured.push({
			url,
			method: init?.method ?? "GET",
			body: init?.body ? JSON.parse(init.body as string) : null,
		});
		return new Response(JSON.stringify({ data }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	};
	const client = createFabric({
		apiKey: "org_test_key",
		baseUrl: "https://test.fabric",
		fetch: stub,
		retry: { maxRetries: 0 },
	});
	return { client, captured };
}

describe("ProjectsResource categories", () => {
	it("lists categories", async () => {
		const { client, captured } = buildClient({
			categories: [{ key: "area", values: [] }],
		});
		const categories = await client.projects.listCategories("p1", {
			org: "example-org",
		});
		expect(categories).toEqual([{ key: "area", values: [] }]);
		expect(captured[0]?.method).toBe("GET");
		expect(captured[0]?.url).toContain(
			"/projects/p1/categories?org=example-org",
		);
	});

	it("resolves a name without creating", async () => {
		const { client, captured } = buildClient({ value: null });
		const value = await client.projects.resolveCategoryValue(
			"p1",
			"area",
			"Payments",
		);
		expect(value).toBeNull();
		expect(captured[0]).toMatchObject({
			method: "POST",
			body: { name: "Payments" },
		});
		expect(captured[0]?.url).toContain(
			"/projects/p1/categories/area/resolve",
		);
	});

	it("sets a feature's values for one category", async () => {
		const { client, captured } = buildClient({
			categoryKey: "area",
			values: [],
		});
		await client.projects.setFeatureCategories(
			"p1",
			"f1",
			"area",
			[{ name: "Payments" }, { id: "v2" }],
			{ allowCreate: false },
		);
		expect(captured[0]).toMatchObject({
			method: "PUT",
			body: {
				values: [{ name: "Payments" }, { id: "v2" }],
				allowCreate: false,
			},
		});
		expect(captured[0]?.url).toContain(
			"/projects/p1/features/f1/categories/area",
		);
	});
});
