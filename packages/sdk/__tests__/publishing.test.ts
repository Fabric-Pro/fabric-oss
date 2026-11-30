import { describe, expect, it, vi } from "vitest";
import { createFabric } from "../src/index.js";

describe("Publishing Suite SDK", () => {
	it("reads a scoped asset without forwarding a retired personal context", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json({ data: { downloadUrl: null } }),
		);
		const client = createFabric({
			apiKey: "example",
			baseUrl: "https://example.com",
			fetch,
		});
		await expect(
			client.publishing.read("project", "topic", "open-asset", {
				assetId: "asset",
				org: "organization",
			}),
		).resolves.toEqual({ downloadUrl: null });
		expect(fetch).toHaveBeenCalledOnce();
		const [url, init] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/projects/project/publishing-topics/topic/operations/open-asset?assetId=asset&org=organization",
		);
		expect(init?.method).toBe("GET");
	});

	it("does not replay a new still request after a server failure", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json(
				{ error: { message: "Unavailable" } },
				{ status: 503 },
			),
		);
		const client = createFabric({
			apiKey: "example",
			baseUrl: "https://example.com",
			fetch,
		});
		await expect(
			client.publishing.write("project", "topic", "capture-still", {
				sourceAssetId: "asset",
			}),
		).rejects.toThrow("Unavailable");
		expect(fetch).toHaveBeenCalledOnce();
	});
});
