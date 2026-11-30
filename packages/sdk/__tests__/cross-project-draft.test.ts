import { describe, expect, it, vi } from "vitest";
import { createFabric, FabricError } from "../src/index.js";

describe("cross-project drafting SDK", () => {
	it("lists eligible sources in the requested organization", async () => {
		const page = { projects: [], nextOffset: null, maxProjects: 6 };
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json({ data: page }),
		);
		const client = createFabric({
			apiKey: "synthetic-key",
			baseUrl: "https://example.com",
			fetch,
		});
		await expect(
			client.contexts.listCrossProjectDraftSources({
				org: "team example",
				search: "sample name",
				offset: 100,
			}),
		).resolves.toEqual(page);
		const url = new URL(String(fetch.mock.calls[0]?.[0]));
		expect(url.pathname).toBe(
			"/api/v1/contexts/cross-project-draft/sources",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			org: "team example",
			search: "sample name",
			offset: "100",
		});
	});

	it("posts the explicit sources once and surfaces a server refusal", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json(
				{ error: { code: "UNAVAILABLE", message: "Try again later." } },
				{ status: 503 },
			),
		);
		const client = createFabric({
			apiKey: "synthetic-key",
			baseUrl: "https://example.com",
			fetch,
			retry: { maxRetries: 2 },
		});
		const input = {
			projectIds: ["project-a", "project-b"],
			prompt: "Draft.",
		};
		await expect(
			client.contexts.generateCrossProjectDraft(input, { org: "team" }),
		).rejects.toBeInstanceOf(FabricError);
		expect(fetch).toHaveBeenCalledOnce();
		const request = fetch.mock.calls[0]?.[1];
		expect(request?.method).toBe("POST");
		expect(JSON.parse(String(request?.body))).toEqual(input);
	});
});
