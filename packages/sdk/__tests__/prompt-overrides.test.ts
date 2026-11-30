import { describe, expect, it, vi } from "vitest";
import { createFabric } from "../src/index.js";

function fixture() {
	const data = { personalCleared: 1, organizationCleared: 2 };
	const fetch = vi.fn<typeof globalThis.fetch>(
		async () =>
			new Response(JSON.stringify({ data }), {
				headers: { "Content-Type": "application/json" },
			}),
	);
	const client = createFabric({
		apiKey: "example-key",
		baseUrl: "https://example.com",
		org: "configured-org",
		fetch,
	});
	return { client, data, fetch };
}

describe("clear prompt overrides SDK", () => {
	it("sends the confirmation and explicit workspace and returns server counts", async () => {
		const { client, data, fetch } = fixture();
		await expect(
			client.prompts.clearAllOverrides({
				org: "selected-org",
				confirmOrganization: true,
			}),
		).resolves.toEqual(data);
		expect(fetch).toHaveBeenCalledOnce();
		const [url, request] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/prompts/bind/clear-all?org=selected-org",
		);
		expect(request?.method).toBe("POST");
		expect(JSON.parse(String(request?.body))).toEqual({
			confirmOrganization: true,
		});
	});

	it("preserves explicit personal confirmation and does not replay a lost response", async () => {
		const { client, fetch } = fixture();
		fetch.mockRejectedValueOnce(new TypeError("Connection lost"));
		await expect(
			client.prompts.clearAllOverrides({ confirmOrganization: false }),
		).rejects.toThrow();
		expect(fetch).toHaveBeenCalledOnce();
		const [url, request] = fetch.mock.calls[0];
		expect(String(url)).toContain("?org=configured-org");
		expect(JSON.parse(String(request?.body))).toEqual({
			confirmOrganization: false,
		});
	});
});
