/**
 * The security scan's "project meta" item marks accepted To Be Overview
 * entries as planned (Fizzy #2188). The item text is prompt-only: the gather
 * records a content query, scanners reload the items and pack them into model
 * chunks, and checkpoints keep item keys, never item text.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OVERVIEW_PLANNED_MARKER } from "../src/project-overview-prompt-marking";

const m = vi.hoisted(() => ({
	findProject: vi.fn(),
	markPlanned: vi.fn(),
}));

vi.mock("../prisma/client", () => ({
	db: {
		project: { findUnique: m.findProject },
		userStory: { findMany: vi.fn(async () => []) },
		projectDocument: { findMany: vi.fn(async () => []) },
	},
	Prisma: {},
}));
vi.mock("../prisma/queries/projects/overview-prompt-marking", () => ({
	markPlannedOverviewFieldsForPrompt: m.markPlanned,
}));

import { getProjectScanContent } from "../prisma/queries/projects/scan";

const scanMeta = async () =>
	(await getProjectScanContent("project-1", { targetType: "PROJECT" }))
		.items[0];

beforeEach(() => {
	vi.clearAllMocks();
	m.findProject.mockResolvedValue({
		name: "Example Project",
		description: "Example description",
		goals: "Ship the portal",
		techStack: ["React", "Kubernetes"],
		organizationId: "row-org",
	});
	m.markPlanned.mockImplementation(async (fields: unknown) => fields);
});

describe("getProjectScanContent project meta (Fizzy #2188)", () => {
	it("keeps today's project meta item with planned marking off", async () => {
		expect(await scanMeta()).toEqual({
			key: "__project_meta__",
			label: "Project context",
			text: "Project: Example Project\nDescription: Example description\nGoals: Ship the portal\nTech stack: React, Kubernetes",
		});
	});

	it("marks only the To Be tech, with the project row's organization", async () => {
		m.markPlanned.mockImplementation(
			async (fields: { techStack: string[] }) => ({
				...fields,
				techStack: fields.techStack.map((tech) =>
					tech === "Kubernetes"
						? `${tech} ${OVERVIEW_PLANNED_MARKER}`
						: tech,
				),
			}),
		);
		const meta = await scanMeta();
		expect(meta?.text).toBe(
			`Project: Example Project\nDescription: Example description\nGoals: Ship the portal\nTech stack: React, Kubernetes ${OVERVIEW_PLANNED_MARKER}`,
		);
		expect(m.markPlanned).toHaveBeenCalledWith(
			expect.objectContaining({
				goals: "Ship the portal",
				techStack: ["React", "Kubernetes"],
			}),
			{ projectId: "project-1", organizationId: "row-org" },
		);
	});
});
