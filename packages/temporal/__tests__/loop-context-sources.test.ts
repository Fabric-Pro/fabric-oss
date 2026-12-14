import { beforeEach, expect, it, vi } from "vitest";
import { loopContextSources } from "../src/lib/coding-execution/loop-context";

const db = vi.hoisted(() => ({
	story: vi.fn(),
	decisions: vi.fn(),
	canRead: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: {
		userStory: { findFirst: db.story },
		architectureDecision: { findMany: db.decisions },
	},
	Prisma: { AnyNull: Symbol("AnyNull") },
	canReadLoopDecisions: db.canRead,
}));
const preview = () =>
	loopContextSources(
		"example-project",
		"example-story",
		"example-org",
		"example-user",
	);
const story = {
	project: { techStack: ["TypeScript"] },
	sourceMeetingTranscriptId: "example-transcript",
};
const decision = {
	identifier: "ADR-7",
	currentVersion: 2,
	title: "Export",
	decision: "Omit internal notes",
	sourceKind: "meeting_decision",
	sourceMetadata: { originalText: "Private meeting excerpt" },
};
beforeEach(() => {
	vi.resetAllMocks();
	db.story.mockResolvedValue(story);
	db.canRead.mockResolvedValue(true);
});
it("stops before loading decisions when the story or read permission is lost", async () => {
	db.story.mockResolvedValueOnce(null);
	expect(await preview()).toBeNull();
	expect(db.canRead).not.toHaveBeenCalled();
	db.canRead.mockResolvedValueOnce(false);
	expect(await preview()).toEqual([
		{ kind: "stack", ref: "tech-stack", text: "TypeScript" },
	]);
	expect(db.decisions).not.toHaveBeenCalled();
});
it("gives the linked version priority and omits duplicate pins, invalid references and private source text", async () => {
	db.decisions
		.mockResolvedValueOnce([decision])
		.mockResolvedValueOnce([
			decision,
			{ ...decision, identifier: "ADR-8", decision: "x".repeat(3001) },
			{ ...decision, identifier: "invalid ref" },
			{ ...decision, identifier: "ADR-9", sourceKind: "manual" },
		]);
	expect(await preview()).toEqual([
		{ kind: "stack", ref: "tech-stack", text: "TypeScript" },
		{
			kind: "meeting-decision",
			ref: "ADR-7.v2",
			text: "Export\nOmit internal notes",
		},
		{
			kind: "decision",
			ref: "ADR-9.v2",
			text: "Export\nOmit internal notes",
		},
	]);
	for (const [query] of db.decisions.mock.calls) {
		expect(query.where).toMatchObject({
			projectId: "example-project",
			organizationId: "example-org",
			status: "ACCEPTED",
			deletedAt: null,
			supersededById: null,
		});
		expect(query.select).not.toHaveProperty("sourceMetadata");
	}
});
it("keeps a bounded preview without broadening to unrelated meetings for a manually created story", async () => {
	db.story.mockResolvedValue({
		...story,
		sourceMeetingTranscriptId: null,
		project: { techStack: [] },
	});
	db.decisions.mockResolvedValueOnce([decision]).mockResolvedValueOnce(
		Array.from({ length: 20 }, (_, i) => ({
			...decision,
			identifier: `PIN-${i}`,
		})),
	);
	const sources = await preview();
	expect(db.decisions.mock.calls[1][0].where.OR).toEqual([
		{ pinnedAt: { not: null } },
	]);
	expect(sources).toHaveLength(20);
	expect(sources?.[0]?.ref).toBe("ADR-7.v2");
});
