import { describe, expect, it, vi } from "vitest";
import { createFabric } from "../src/index.js";

const input = {
	bindingId: "example-binding",
	expectedPromptVersionId: "example-version",
	expectedUpdatedAt: "2026-11-30T12:00:00.000Z",
	enabled: true,
	confirm: true,
	expectedClearedOrganizationBindings: 1,
} as const;

describe("System enforcement SDK", () => {
	it("sends exact freshness and confirmation without automatic POST retries", async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockRejectedValue(new TypeError("Example lost response"));
		const fabric = createFabric({
			apiKey: "example-key",
			baseUrl: "https://example.com",
			fetch,
		});
		await expect(
			fabric.prompts.setSystemEnforcement(input),
		).rejects.toThrow();
		expect(fetch).toHaveBeenCalledOnce();
		const [url, request] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/prompts/bind/system-enforcement",
		);
		expect(request?.method).toBe("POST");
		expect(JSON.parse(String(request?.body))).toEqual(input);
	});
	it("reads platform state for a subsequent guarded transition", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					data: [{ id: "example-binding", systemEnforced: false }],
				}),
				{ headers: { "Content-Type": "application/json" } },
			),
		);
		const fabric = createFabric({
			apiKey: "example-key",
			baseUrl: "https://example.com",
			fetch,
		});
		expect(await fabric.prompts.listSystemEnforcement()).toEqual([
			{ id: "example-binding", systemEnforced: false },
		]);
	});
});
