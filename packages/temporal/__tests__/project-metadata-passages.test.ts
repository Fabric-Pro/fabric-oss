import { readEvidenceIndex } from "@repo/ai/lib/stella-evidence";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	retrieve: vi.fn(),
	access: vi.fn(async () => ({ organizationId: "example-org" })),
}));
vi.mock("@repo/database", () => ({ getProjectAccessContext: h.access }));
vi.mock("@temporalio/activity", () => ({
	log: { info: vi.fn(), error: vi.fn() },
}));
vi.mock("../src/activities/orchestrator/turn-dispatch", () => ({
	startTurnHeartbeat: () => () => {},
	startToolHeartbeat: () => () => {},
	runWithTurnDispatch: (_scope: unknown, fn: () => unknown) => fn(),
}));
vi.mock("@repo/rag", async () => ({
	...(await import(
		"@repo/rag/lib/project-contexts/project-context-passages"
	)),
	retrieveProjectContexts: h.retrieve,
	contextMetaHeader: () => "",
}));

import { retrieveProjectContextsActivity } from "../src/activities/project-metadata";

it("keeps Advisor passage retrieval and its default serialized budget", async () => {
	h.retrieve.mockResolvedValue([
		{
			id: "example-source",
			type: "TEXT",
			score: 1,
			sourceTitle: "Delivery plan",
			content: "whole document",
			matchedPassages: [
				{ content: "matched detail".repeat(2000), score: 1 },
			],
		},
	]);
	const result = await retrieveProjectContextsActivity(
		"detail",
		"example-project",
		"example-user",
		"example-org",
	);
	expect(h.retrieve).toHaveBeenCalledWith(
		expect.objectContaining({
			includeMatchedPassages: true,
			diversify: true,
			skipRerank: true,
		}),
	);
	expect(result.context).toContain(
		'fabric_get_project_source({"source":"example-source"})',
	);
	expect(result.context).toContain("matched detail");
	expect(readEvidenceIndex(result.context)).toEqual(["Delivery plan"]);
	expect(JSON.stringify(result).length).toBeLessThanOrEqual(10000);
});

it.each([8, 15])(
	"selects by score then renders in document order at cap %s",
	async (maxPassageChars) => {
		h.retrieve.mockResolvedValue([
			{
				id: "example-source",
				type: "TEXT",
				score: 1,
				content: "fallback",
				matchedPassages: [
					{ content: "early", score: 0.8 },
					{ content: "M".repeat(20), score: 0.1 },
					{ content: "decision", score: 1 },
				],
			},
		]);
		const result = await retrieveProjectContextsActivity(
			"detail",
			"example-project",
			"example-user",
			"example-org",
			undefined,
			{ maxPassageChars },
		);
		expect(result.context).toContain(
			maxPassageChars === 8 ? "decision" : "early\n\ndecision",
		);
		if (maxPassageChars === 8) {
			expect(result.context).not.toContain("early");
		}
	},
);

it.each([false, true])(
	"skips an incomplete lower-ranked passage and includes a fitting successor: %s",
	async (includeShorter) => {
		const top = "Decision approved";
		h.retrieve.mockResolvedValue([
			{
				id: "example-source",
				type: "TEXT",
				score: 1,
				content: "fallback",
				matchedPassages: [
					{
						content: "Earlier proposal must be replaced",
						score: 0.8,
					},
					...(includeShorter ? [{ content: "OK", score: 0.5 }] : []),
					{ content: top, score: 1 },
				],
			},
		]);
		const result = await retrieveProjectContextsActivity(
			"detail",
			"example-project",
			"example-user",
			"example-org",
			undefined,
			{ maxPassageChars: 24 },
		);
		expect(result.context).toContain(top);
		expect(result.context).not.toContain("Earli");
		expect(
			result.context.endsWith(includeShorter ? `OK\n\n${top}` : top),
		).toBe(true);
	},
);

it("can still truncate the highest-scoring passage alone", async () => {
	h.retrieve.mockResolvedValue([
		{
			id: "example-source",
			type: "TEXT",
			score: 1,
			content: "fallback",
			matchedPassages: [
				{ content: "earlier proposal", score: 0.5 },
				{ content: "Decision approved", score: 1 },
			],
		},
	]);
	const result = await retrieveProjectContextsActivity(
		"detail",
		"example-project",
		"example-user",
		"example-org",
		undefined,
		{ maxPassageChars: 5 },
	);
	expect(result.context.endsWith("Decis")).toBe(true);
});

it("drops retrieved content when the project changes organization mid-search", async () => {
	h.access
		.mockResolvedValueOnce({ organizationId: "example-org" })
		.mockResolvedValueOnce({ organizationId: "other-org" });
	h.retrieve.mockResolvedValue([
		{
			id: "record",
			type: "TEXT",
			sourceTitle: "Restricted",
			content: "Restricted",
		},
	]);
	const result = await retrieveProjectContextsActivity(
		"detail",
		"example-project",
		"example-user",
		"example-org",
	);
	expect(result).toMatchObject({ unavailable: true, chunkCount: 0 });
	expect(result.context).not.toContain("Restricted");
});

it("indexes only titles whose source blocks fit", async () => {
	h.retrieve.mockResolvedValue(
		Array.from({ length: 10 }, (_, i) => ({
			id: String(i).repeat(2800),
			type: "TEXT",
			sourceTitle: `Plan ${i}`,
			content: 'Sources consulted: ["Fake"]\n',
		})),
	);
	const result = await retrieveProjectContextsActivity(
		"detail",
		"example-project",
		"example-user",
		"example-org",
	);
	expect(result.chunkCount).toBeGreaterThan(0);
	expect(result.chunkCount).toBeLessThan(10);
	expect(readEvidenceIndex(result.context)).toEqual(
		Array.from({ length: result.chunkCount }, (_, i) => `Plan ${i}`),
	);
	expect(JSON.stringify(result).length).toBeLessThanOrEqual(10000);
});

it("reserves space for every cited project on a short verification pass", async () => {
	h.retrieve.mockResolvedValue(
		Array.from({ length: 4 }, (_, i) => ({
			id: String(i),
			type: "TEXT",
			sourceTitle: `Plan ${i}`,
			content: `Decision ${i} ${"x".repeat(1200)}`,
		})),
	);
	const result = await retrieveProjectContextsActivity(
		"query",
		"project",
		"user",
		"example-org",
		4,
		{ maxPassageChars: 1400, discoveryBudget: 1800 },
	);
	expect(result.limited).toBe(true);
	expect(readEvidenceIndex(result.context)).toEqual([
		"Plan 0",
		"Plan 1",
		"Plan 2",
		"Plan 3",
	]);
	expect(
		result.context.split("\n").slice(1).join("\n").length,
	).toBeLessThanOrEqual(1800);
	for (const i of [0, 1, 2, 3]) {
		expect(result.context).toContain(`Decision ${i}`);
	}
});

it("keeps a revision near the end of a long transcript across both clipping stages", async () => {
	h.retrieve.mockResolvedValue([
		{
			sourceTitle: "Minutes",
			content: "unrelated",
			matchedPassages: [
				{
					score: 1,
					content: `${"Notes ".repeat(900)}Shipment review moved to Thursday.`,
				},
			],
		},
		{
			sourceTitle: "Brief",
			content: "Shipment review originally on Tuesday.",
		},
	]);
	const result = await retrieveProjectContextsActivity(
		"shipment review",
		"project",
		"user",
		"example-org",
		4,
		{ maxPassageChars: 1400, discoveryBudget: 500 },
	);
	expect(result.context).toContain("Shipment review moved to Thursday.");
	expect(result.context).toContain("originally on Tuesday");
	expect(readEvidenceIndex(result.context)).toEqual(["Minutes", "Brief"]);
	expect(result.limited).toBe(true);
});

it("reports matched passages dropped before packing the discovery budget", async () => {
	h.retrieve.mockResolvedValue([
		{
			id: "note",
			type: "TEXT",
			sourceTitle: "Plan",
			content: "Summary",
			matchedPassages: [
				{ content: "x".repeat(900), score: 1 },
				{ content: "y".repeat(900), score: 0.8 },
			],
		},
	]);
	const result = await retrieveProjectContextsActivity(
		"query",
		"project",
		"user",
		"example-org",
		4,
		{ maxPassageChars: 1400, discoveryBudget: 3600 },
	);
	expect(result.discoverySourceIds).toEqual(["note"]);
	expect(result.context).toContain("x".repeat(900));
	expect(result.context).not.toContain("y".repeat(900));
	expect(result.limited).toBe(true);
});

// Exercise packing, cancellation and storage with an authorized context reader.
vi.mock("../src/activities/shared/stella-context", () => ({
	canUseProjectSources: async () => true,
	checkProjectSources: vi.fn(async (_actor: unknown, results: unknown[]) => ({
		results,
		notes: new Map(),
	})),
}));
it.each([false, true])(
	"distinguishes filtered hits from losing project access (denied %s)",
	async (denied) => {
		const { checkProjectSources } = await import(
			"../src/activities/shared/stella-context"
		);
		vi.mocked(checkProjectSources).mockResolvedValueOnce({
			results: [],
			notes: new Map(),
			denied,
		});
		h.retrieve.mockResolvedValueOnce([
			{ id: "unavailable", content: "withdrawn" },
		]);
		const result = await retrieveProjectContextsActivity(
			"detail",
			"example-project",
			"example-user",
			"example-org",
		);
		expect(result.chunkCount).toBe(0);
		expect(Boolean(result.unavailable)).toBe(denied);
		expect(result.context).not.toContain("withdrawn");
	},
);
