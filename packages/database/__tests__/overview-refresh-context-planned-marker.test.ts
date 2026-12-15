/**
 * Overview refresh evidence never carries the planned marker (Fizzy #2188).
 *
 * Prompts mark accepted To Be Overview items as planned. A model can copy that
 * marker into text that is saved: a story description or a generated
 * document. The refresh reads those rows as evidence, so it strips the marker
 * first; otherwise a planned item would keep reading as planned after it
 * shipped.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const projectFindFirst = vi.fn();
const itemFindMany = vi.fn();
const storyFindMany = vi.fn();
const documentFindMany = vi.fn();
const analysisFindMany = vi.fn();

vi.mock("../prisma/client", () => ({
	db: {
		project: { findFirst: (...a: unknown[]) => projectFindFirst(...a) },
		projectOverviewItem: {
			findMany: (...a: unknown[]) => itemFindMany(...a),
		},
		userStory: { findMany: (...a: unknown[]) => storyFindMany(...a) },
		projectDocument: {
			findMany: (...a: unknown[]) => documentFindMany(...a),
		},
		atlasAnalysis: {
			findMany: (...a: unknown[]) => analysisFindMany(...a),
		},
	},
	Prisma: {},
}));

import { loadOverviewRefreshProjectState } from "../prisma/queries/projects/overview-refresh-context";
import {
	OVERVIEW_PLANNED_MARKER,
	withOverviewPlannedMarker,
} from "../src/project-overview-prompt-marking";

const updatedAt = new Date("2026-12-01T00:00:00Z");

beforeEach(() => {
	vi.clearAllMocks();
	projectFindFirst.mockResolvedValue({
		id: "project-1",
		name: "Example",
		description: null,
		status: "ACTIVE",
		deletedAt: null,
	});
	itemFindMany.mockResolvedValue([]);
	analysisFindMany.mockResolvedValue([]);
});

describe("loadOverviewRefreshProjectState evidence text", () => {
	it("strips a copied planned marker from story descriptions and document excerpts", async () => {
		storyFindMany.mockResolvedValue([
			{
				id: "story-1",
				title: "Deploy",
				description: `Runs on ${withOverviewPlannedMarker("Kubernetes")}.`,
				kind: "FEATURE",
				externalId: null,
				updatedAt,
			},
		]);
		documentFindMany.mockResolvedValue([
			{
				id: "doc-1",
				title: "Spec",
				type: "TECHNICAL_SPEC",
				content: `Stack: React, ${withOverviewPlannedMarker("Kubernetes")}`,
				updatedAt,
			},
		]);

		const state = await loadOverviewRefreshProjectState({
			projectId: "project-1",
			organizationId: "org-1",
		});

		expect(state.roadmapItems[0]?.description).toContain(
			"Runs on Kubernetes.",
		);
		expect(state.generatedDocuments[0]?.excerpt).toBe(
			"Stack: React, Kubernetes",
		);
		expect(JSON.stringify(state)).not.toContain(OVERVIEW_PLANNED_MARKER);
	});

	it("leaves text without the marker unchanged", async () => {
		storyFindMany.mockResolvedValue([
			{
				id: "story-1",
				title: "Deploy",
				description: null,
				kind: "FEATURE",
				externalId: null,
				updatedAt,
			},
		]);
		documentFindMany.mockResolvedValue([
			{
				id: "doc-1",
				title: "Spec",
				type: "TECHNICAL_SPEC",
				content: "Stack: React",
				updatedAt,
			},
		]);

		const state = await loadOverviewRefreshProjectState({
			projectId: "project-1",
			organizationId: "org-1",
		});

		expect(state.roadmapItems[0]?.description).toBeNull();
		expect(state.generatedDocuments[0]?.excerpt).toBe("Stack: React");
	});
});
