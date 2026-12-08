import { describe, expect, it, vi } from "vitest";
import { createFabric } from "../src/index.js";

describe("Prototypes SDK (Fizzy #2611)", () => {
	it("starts a run with an explicit disclosure answer", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json(
				{ data: { runId: "run-1", status: "PENDING" } },
				{ status: 202 },
			),
		);
		const client = createFabric({
			apiKey: "example",
			baseUrl: "https://example.com",
			fetch,
		});

		await expect(
			client.prototypes.generate("project/1", {
				storyId: "story-1",
				idea: "An archive view",
				acknowledgeStyleDisclosure: true,
			}),
		).resolves.toEqual({ runId: "run-1", status: "PENDING" });

		const [url, init] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/projects/project%2F1/prototypes",
		);
		expect(init?.method).toBe("POST");
		expect(JSON.parse(String(init?.body))).toEqual({
			storyId: "story-1",
			idea: "An archive view",
			acknowledgeStyleDisclosure: true,
		});
	});

	it("reads a run", async () => {
		const run = {
			id: "run-1",
			storyId: "story-1",
			status: "SUCCEEDED",
			error: null,
			frameId: "frame-1",
			styleSource: "fabric-kit",
			styleReason: "The project is built on the Fabric UI kit",
			startedAt: "2026-12-07T12:00:00.000Z",
			completedAt: "2026-12-07T12:03:00.000Z",
		};
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json({ data: run }),
		);
		const client = createFabric({
			apiKey: "example",
			baseUrl: "https://example.com",
			fetch,
		});

		await expect(
			client.prototypes.getRun("project-1", "run-1"),
		).resolves.toEqual(run);
		const [url, init] = fetch.mock.calls[0];
		expect(String(url)).toBe(
			"https://example.com/api/v1/projects/project-1/prototypes/runs/run-1",
		);
		expect(init?.method).toBe("GET");
	});

	it("surfaces the server's refusal", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json(
				{
					error: {
						code: "BAD_REQUEST",
						message:
							"Confirm that the project's style material may be sent to your organization's AI model.",
					},
				},
				{ status: 400 },
			),
		);
		const client = createFabric({
			apiKey: "example",
			baseUrl: "https://example.com",
			fetch,
		});
		await expect(
			client.prototypes.generate("project-1", {
				storyId: "story-1",
				acknowledgeStyleDisclosure: false,
			}),
		).rejects.toThrow("Confirm that the project's style material");
	});
});
