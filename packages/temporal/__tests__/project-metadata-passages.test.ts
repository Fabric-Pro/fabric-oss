import { readEvidenceIndex } from "@repo/ai/lib/stella-evidence";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	retrieve: vi.fn(),
	notes: vi.fn().mockResolvedValue([]),
	access: vi.fn(async () => ({ organizationId: "example-org" })),
}));
vi.mock("@repo/database", () => ({
	getProjectAccessContext: h.access,
	findConfidentialTranscriptContextIds: async () => new Set(["private-note"]),
	db: { projectContext: { findMany: h.notes } },
}));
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
	contextMetaHeader: (row: {
		aiInstructions?: string;
		sourceType?: string;
	}) =>
		row.aiInstructions ? `${row.sourceType} ${row.aiInstructions}\n` : "",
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
	checkProjectSources: vi.fn(
		async (
			_actor: unknown,
			results: { id: string; chatSource?: { updatedAt?: string } }[],
		) => ({
			results,
			notes: new Map(
				results
					.filter((r) => r.chatSource)
					.map((r) => [
						r.id,
						`Saved in Fabric ${r.chatSource?.updatedAt}\n`,
					]),
			),
		}),
	),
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
const lookupNotes = () =>
	retrieveProjectContextsActivity(
		"order filters",
		"example-project",
		"example-user",
		"example-org",
		4,
		{ discoveryBudget: 1100, maxPassageChars: 400 },
	);
const saved = {
	id: "note",
	content: "Save order filters",
	type: "TEXT",
	sourceTitle: "Notes",
	updatedAt: new Date("2025-01-01"),
};
it.each([false, true])(
	"finds authorized local notes when the index has no results (failed=%s)",
	async (failed) => {
		if (failed) {
			h.retrieve.mockRejectedValueOnce(new Error("Missing embeddings"));
		} else {
			h.retrieve.mockResolvedValueOnce([]);
		}
		h.notes.mockResolvedValueOnce([saved]);
		const result = await lookupNotes();
		expect(h.notes).toHaveBeenLastCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					projectId: "example-project",
					organizationId: "example-org",
					project: { organizationId: "example-org", deletedAt: null },
					indexingExcluded: false,
					extractionStatus: "COMPLETED",
					id: { notIn: ["private-note"] },
					type: { in: ["TEXT", "MEETING_TRANSCRIPT"] },
					AND: ["order", "filters"].map((contains) => ({
						content: { contains, mode: "insensitive" },
					})),
				}),
				take: 4,
			}),
		);
		expect(result.limited).toBe(true);
		expect(Boolean(result.wholeNotes)).toBe(!failed);
		expect(result.context).toContain(saved.content);
		expect(readEvidenceIndex(result.context)).toEqual(["Notes"]);
	},
);
it("rechecks confidentiality and revisions before returning a literal hit", async () => {
	const { checkProjectSources } = await import(
		"../src/activities/shared/stella-context"
	);
	h.retrieve.mockResolvedValueOnce([]);
	h.notes.mockResolvedValueOnce([saved]);
	vi.mocked(checkProjectSources).mockResolvedValueOnce({
		results: [],
		notes: new Map(),
		denied: true,
	});
	const result = await lookupNotes();
	expect(checkProjectSources).toHaveBeenLastCalledWith(
		expect.objectContaining({ organizationId: "example-org" }),
		[
			expect.objectContaining({
				chatSource: {
					id: "note",
					updatedAt: saved.updatedAt.toISOString(),
				},
			}),
		],
	);
	expect(result.unavailable).toBe(true);
	expect(result.context).not.toContain(saved.content);
});
it("does not describe a failed search as an empty index", async () => {
	h.retrieve.mockRejectedValueOnce(new Error("Missing embeddings"));
	h.notes.mockResolvedValueOnce([]);
	expect((await lookupNotes()).unavailable).toBe(true);
});
it("uses the same authorized notes for a chat attached to the project and marks the result partial", async () => {
	h.retrieve.mockRejectedValueOnce(new Error("No embeddings"));
	h.notes.mockResolvedValueOnce([saved]);
	const result = await retrieveProjectContextsActivity(
		"filters",
		"example-project",
		"example-user",
		"example-org",
		4,
		{ usageConversationId: "chat" },
	);
	expect(readEvidenceIndex(result.context)).toEqual(["Notes"]);
	expect(result.context).toContain("Partial search.");
	expect(result.context).toContain(saved.content);
});

it("reports unavailable after an index failure when every literal result became inaccessible", async () => {
	const { checkProjectSources } = await import(
		"../src/activities/shared/stella-context"
	);
	h.retrieve.mockRejectedValueOnce(new Error("Missing embeddings"));
	h.notes.mockResolvedValueOnce([saved]);
	vi.mocked(checkProjectSources).mockResolvedValueOnce({
		results: [],
		notes: new Map(),
	});
	const result = await lookupNotes();
	expect(result.unavailable).toBe(true);
	expect(result.context).not.toContain(saved.content);
});
it("searches for the topic of a natural question and retains note guidance", async () => {
	h.retrieve.mockResolvedValueOnce([]);
	h.notes.mockResolvedValueOnce([
		{ ...saved, sourceType: "Minutes", aiInstructions: "Superseded" },
	]);
	const result = await retrieveProjectContextsActivity(
		"What did the team decide about order filters?",
		"example-project",
		"example-user",
		"example-org",
		4,
		{ usageConversationId: "chat" },
	);
	expect(h.notes).toHaveBeenLastCalledWith(
		expect.objectContaining({
			where: expect.objectContaining({
				AND: ["order", "filters"].map((contains) => ({
					content: { contains, mode: "insensitive" },
				})),
			}),
			select: expect.objectContaining({
				sourceType: true,
				aiInstructions: true,
			}),
		}),
	);
	expect(result.context).toContain("Minutes Superseded");
});

it("does not bypass guidance when quoting short saved notes", async () => {
	h.retrieve.mockResolvedValueOnce([]);
	h.notes.mockResolvedValueOnce([{ ...saved, aiInstructions: "Superseded" }]);
	expect((await lookupNotes()).wholeNotes).toBeUndefined();
});
it("keeps stale sync warnings out of direct quotations", async () => {
	const { checkProjectSources } = await import(
		"../src/activities/shared/stella-context"
	);
	h.retrieve.mockResolvedValueOnce([]);
	h.notes.mockResolvedValueOnce([saved]);
	vi.mocked(checkProjectSources).mockImplementationOnce(
		async (_, results) => ({
			results,
			notes: new Map([["note", "Sync overdue\n"]]),
		}),
	);
	const result = await lookupNotes();
	expect(result.wholeNotes).toBeUndefined();
	expect(result.context).toContain("Sync overdue");
});
it("allows complete local notes when no embedding provider was set up", async () => {
	const cause = Object.assign(new Error("No provider"), {
		name: "AIProviderNotConfiguredError",
	});
	h.retrieve.mockRejectedValueOnce(new Error("No index", { cause }));
	h.notes.mockResolvedValueOnce([saved]);
	const result = await lookupNotes();
	expect(result.wholeNotes).toBe(true);
	expect(result.limited).toBe(true);
});

it("keeps a newly saved decision alongside older index hits within the source cap", async () => {
	h.retrieve.mockResolvedValueOnce(
		Array.from({ length: 4 }, (_, i) => ({
			id: `plan${i}`,
			sourceTitle: `Plan ${i}`,
			content: `Indexed plan ${i}`,
		})),
	);
	h.notes.mockResolvedValueOnce([saved]);
	const answer = await lookupNotes();
	expect(h.notes).toHaveBeenLastCalledWith(
		expect.objectContaining({
			take: 1,
			where: expect.objectContaining({
				embeddedAt: null,
				extractionError: null,
				indexingExcluded: false,
				id: { notIn: ["private-note"] },
				updatedAt: { gte: expect.any(Date) },
			}),
		}),
	);
	expect(answer.discoverySourceIds).toEqual([
		"plan0",
		"note",
		"plan1",
		"plan2",
	]);
	expect(answer.context).toContain("Save order filters");
	expect(answer.context).not.toContain("Indexed plan 3");
	expect(answer.limited).toBe(true);
	expect(answer.keywordOnly).toBeUndefined();
});
it("never duplicates an indexing hit or accepts a withdrawn supplement", async () => {
	const { checkProjectSources } = await import(
		"../src/activities/shared/stella-context"
	);
	h.retrieve.mockResolvedValueOnce([{ id: "note", content: "current" }]);
	h.notes.mockResolvedValueOnce([saved]);
	expect((await lookupNotes()).discoverySourceIds).toEqual(["note"]);
	h.retrieve.mockResolvedValueOnce([{ id: "plan", content: "allowed" }]);
	h.notes.mockResolvedValueOnce([saved]);
	vi.mocked(checkProjectSources).mockResolvedValueOnce({
		results: [{ id: "plan", type: "TEXT", content: "allowed", score: 1 }],
		notes: new Map(),
	});
	const answer = await lookupNotes();
	expect(answer.discoverySourceIds).toEqual(["plan"]);
	expect(answer.context).not.toContain("Save order filters");
	expect(answer.limited).toBe(true);
});
it("keeps verified search results with a partial signal when supplemental search fails", async () => {
	h.retrieve.mockResolvedValueOnce([{ id: "plan", content: "allowed" }]);
	h.notes.mockRejectedValueOnce(new Error("offline"));
	const answer = await lookupNotes();
	expect(answer.context).toContain("allowed");
	expect(answer.limited).toBe(true);
});
it("prefers the requested ticket to a high scoring near match without a reranking request", async () => {
	h.retrieve.mockResolvedValueOnce([
		{
			id: "plan",
			content: "summary",
			matchedPassages: [
				{ content: `ORD-879 ${"x".repeat(100)}`, score: 0.99 },
				{ content: "ORD-87 moved to Friday", score: 0.7 },
			],
		},
	]);
	const answer = await retrieveProjectContextsActivity(
		"What changed for ORD-87?",
		"project",
		"user",
		"example-org",
		4,
		{ discoveryBudget: 480, maxPassageChars: 40 },
	);
	expect(answer.context).toContain("ORD-87 moved to Friday");
	expect(answer.context).not.toContain("ORD-879");
	expect(answer.limited).toBe(true);
});

const discoverNotes = (query: string) =>
	retrieveProjectContextsActivity(
		query,
		"example-project",
		"example-user",
		"example-org",
		4,
		{ discoveryBudget: 1100, maxPassageChars: 400 },
	);
it.each(["ORD-87", "`ORD-87`"])(
	"checks exact ticket boundaries before selecting a recent note for %s",
	async (key) => {
		h.retrieve.mockResolvedValueOnce([{ id: "plan", content: "old plan" }]);
		h.notes.mockResolvedValueOnce([
			{ ...saved, id: "other", content: "ORD-879 shipped" },
			{ ...saved, content: "ORD-87 paused" },
		]);
		const result = await discoverNotes(`What happened to ${key}?`);
		expect(h.notes).toHaveBeenLastCalledWith(
			expect.objectContaining({ take: 8 }),
		);
		expect(result.context).toContain("ORD-87 paused");
		expect(result.context).not.toContain("ORD-879");
		expect(result.discoverySourceIds).toEqual(["plan", "note"]);
	},
);
it("does not displace a vector match with accidental substring hits", async () => {
	h.retrieve.mockResolvedValueOnce([
		{ id: "plan", content: "API rate limits" },
	]);
	h.notes.mockResolvedValueOnce([{ ...saved, content: "separate capital" }]);
	const result = await discoverNotes("API rate");
	expect(result.discoverySourceIds).toEqual(["plan"]);
});
it("matches the topic near the end of a conversational question", async () => {
	h.retrieve.mockResolvedValueOnce([{ id: "plan", content: "older policy" }]);
	h.notes.mockResolvedValueOnce([
		{ ...saved, content: "Client invoicing changed" },
	]);
	const result = await discoverNotes(
		"Were there any updates after yesterday's client call regarding invoicing?",
	);
	expect(h.notes).toHaveBeenLastCalledWith(
		expect.objectContaining({
			where: expect.objectContaining({
				AND: ["invoicing", "client"].map((contains) => ({
					content: { contains, mode: "insensitive" },
				})),
			}),
		}),
	);
	expect(result.context).toContain("Client invoicing changed");
});
it("checks the latest note when a semantic hit names the same source at an older revision", async () => {
	h.retrieve.mockResolvedValueOnce([
		{
			id: saved.id,
			content: "old version",
			chatSource: { id: saved.id, updatedAt: "2024-01-01T00:00:00.000Z" },
		},
	]);
	h.notes.mockResolvedValueOnce([saved]);
	const result = await lookupNotes();
	expect(result.discoverySourceIds).toEqual([saved.id]);
	expect(result.context).not.toContain("old version");
	expect(result.context).toContain(saved.content);
});
