import { describe, expect, it, vi } from "vitest";
import { createFabric, FabricError } from "../src/index.js";

describe("private dashboard SDK", () => {
	it.each(["report", "requirements"] as const)(
		"sends a %s selection once for the explicit project",
		async (kind) => {
			const fetch = vi.fn<typeof globalThis.fetch>(async () =>
				Response.json({ data: { status: "reconnect" } }),
			);
			const client = createFabric({
				apiKey: "example-oauth-token",
				baseUrl: "https://example.com",
				fetch,
			});
			await expect(
				client.contexts.dashboardDraft("project one", {
					org: "team one",
					kind,
				}),
			).resolves.toEqual({ status: "reconnect" });
			const url = new URL(String(fetch.mock.calls[0]?.[0]));
			expect(url.pathname).toBe(
				"/api/v1/projects/project%20one/contexts/dashboard/draft",
			);
			expect(url.searchParams.get("org")).toBe("team one");
			expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
				kind,
			});
			expect(fetch).toHaveBeenCalledOnce();
		},
	);
	it("encodes the project and organization for a connection-state read", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json({ data: { status: "reconnect" } }),
		);
		const client = createFabric({
			apiKey: "example-oauth-token",
			baseUrl: "https://example.com",
			fetch,
		});
		await expect(
			client.contexts.dashboardStatus("project one", { org: "team one" }),
		).resolves.toEqual({ status: "reconnect" });
		const url = new URL(String(fetch.mock.calls[0]?.[0]));
		expect(url.pathname).toBe(
			"/api/v1/projects/project%20one/contexts/dashboard",
		);
		expect(url.searchParams.get("org")).toBe("team one");
	});
	it("sends an empty draft request once even when client retries are enabled", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json(
				{ error: { code: "UNAVAILABLE", message: "Try again." } },
				{ status: 503 },
			),
		);
		const client = createFabric({
			apiKey: "example-oauth-token",
			baseUrl: "https://example.com",
			fetch,
			retry: { maxRetries: 2 },
		});
		await expect(
			client.contexts.dashboardDraft("example-project"),
		).rejects.toBeInstanceOf(FabricError);
		expect(fetch).toHaveBeenCalledOnce();
		expect(String(fetch.mock.calls[0]?.[0])).toContain(
			"/contexts/dashboard/draft",
		);
		expect(fetch.mock.calls[0]?.[1]?.method).toBe("POST");
		expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({});
	});
});
