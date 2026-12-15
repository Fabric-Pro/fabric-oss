/**
 * The delegation message's `<project-context>` stack line marks accepted To
 * Be Overview entries as planned (Fizzy #2188).
 */
import { OVERVIEW_PLANNED_MARKER } from "@repo/database/src/project-overview-prompt-marking";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	findUnique: vi.fn(),
	markPlanned: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	hasProjectAccess: vi.fn(async () => true),
	db: {
		projectWeaveConfig: { findUnique: vi.fn(async () => null) },
		project: { findUnique: m.findUnique },
	},
	markPlannedOverviewFieldsForPrompt: m.markPlanned,
}));

import { enrichWeaveDelegationMessage } from "../enrich-delegation";

// weave_spindle is not RAG-eligible, so only the project context is added.
const enrich = () =>
	enrichWeaveDelegationMessage({
		agentId: "weave_spindle",
		message: "plan",
		projectId: "example-project",
		userId: "example-user",
		organizationId: "input-org",
	});

beforeEach(() => {
	vi.clearAllMocks();
	m.findUnique.mockResolvedValue({
		name: "Example Project",
		description: null,
		techStack: ["React", "Kubernetes"],
		organizationId: "row-org",
	});
	m.markPlanned.mockImplementation(async (fields: unknown) => fields);
});

it("keeps today's project context with planned marking off (Fizzy #2188)", async () => {
	expect(await enrich()).toBe(
		"<project-context>\nProject: Example Project\nStack: React, Kubernetes\n</project-context>\n\nplan",
	);
});

it("marks only the To Be tech, with the project row's organization (Fizzy #2188)", async () => {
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
	const result = await enrich();
	expect(result).toContain(
		`\nStack: React, Kubernetes ${OVERVIEW_PLANNED_MARKER}\n`,
	);
	expect(result.split(OVERVIEW_PLANNED_MARKER)).toHaveLength(2);
	expect(m.markPlanned).toHaveBeenCalledWith(
		expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
		{ projectId: "example-project", organizationId: "row-org" },
	);
});
