import { OVERVIEW_PLANNED_MARKER } from "@repo/database/src/project-overview-prompt-marking";
import { beforeEach, expect, it, vi } from "vitest";
import { loopContextSources } from "../src/lib/coding-execution/loop-context";

const db = vi.hoisted(() => ({
	story: vi.fn(),
	decisions: vi.fn(),
	canRead: vi.fn(),
	markPlanned: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: {
		userStory: { findFirst: db.story },
		architectureDecision: { findMany: db.decisions },
	},
	Prisma: { AnyNull: Symbol("AnyNull") },
	canReadLoopDecisions: db.canRead,
	markPlannedOverviewFieldsForPrompt: db.markPlanned,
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
	// Planned marking off (Fizzy #2188): the fields come back untouched.
	db.markPlanned.mockImplementation(async (fields: unknown) => fields);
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
const markKubernetes = async (fields: { techStack: string[] }) => ({
	...fields,
	techStack: fields.techStack.map((tech) =>
		tech === "Kubernetes" ? `${tech} ${OVERVIEW_PLANNED_MARKER}` : tech,
	),
});
it("marks the accepted To Be tech in the reviewed stack source, with the project row's organization (Fizzy #2188)", async () => {
	db.canRead.mockResolvedValue(false);
	db.story.mockResolvedValue({
		...story,
		project: {
			techStack: ["React", "Kubernetes"],
			organizationId: "row-org",
		},
	});
	db.markPlanned.mockImplementation(markKubernetes);
	const snapshot = await preview();
	expect(snapshot).toEqual([
		{
			kind: "stack",
			ref: "tech-stack",
			text: `React, Kubernetes ${OVERVIEW_PLANNED_MARKER}`,
		},
	]);
	expect(db.markPlanned).toHaveBeenCalledWith(
		expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
		{
			projectId: "example-project",
			organizationId: "row-org",
			strict: true,
		},
	);
	// The loop.ts dispatch check re-reads the sources and requires every
	// snapshot source to match one by ref, kind and text.
	const allowed = await preview();
	expect(
		snapshot?.every((s) =>
			allowed?.some(
				(current) =>
					current.ref === s.ref &&
					current.kind === s.kind &&
					current.text === s.text,
			),
		),
	).toBe(true);
});
it("applies the stack size limit to the raw join, so marking never drops the stack (Fizzy #2188)", async () => {
	db.canRead.mockResolvedValue(false);
	const filler = "x".repeat(3000 - ", Kubernetes".length);
	db.story.mockResolvedValue({
		...story,
		project: {
			techStack: [filler, "Kubernetes"],
			organizationId: "row-org",
		},
	});
	expect(await preview()).toEqual([
		{ kind: "stack", ref: "tech-stack", text: `${filler}, Kubernetes` },
	]);
	db.markPlanned.mockImplementation(markKubernetes);
	expect(await preview()).toEqual([
		{
			kind: "stack",
			ref: "tech-stack",
			text: `${filler}, Kubernetes ${OVERVIEW_PLANNED_MARKER}`,
		},
	]);
	db.story.mockResolvedValue({
		...story,
		project: {
			techStack: [`${filler}x`, "Kubernetes"],
			organizationId: "row-org",
		},
	});
	expect(await preview()).toEqual([]);
});
it("marks strictly, so a marking fault throws instead of reading as a changed stack (Fizzy #2188)", async () => {
	db.canRead.mockResolvedValue(false);
	db.story.mockResolvedValue({
		...story,
		project: { techStack: ["Kubernetes"], organizationId: "row-org" },
	});
	await preview();
	expect(db.markPlanned).toHaveBeenCalledWith(
		{ techStack: ["Kubernetes"] },
		{
			projectId: "example-project",
			organizationId: "row-org",
			strict: true,
		},
	);
	db.markPlanned.mockRejectedValueOnce(new Error("flag store unavailable"));
	await expect(preview()).rejects.toThrow("flag store unavailable");
});
