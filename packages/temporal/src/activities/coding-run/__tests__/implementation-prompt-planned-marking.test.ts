/**
 * The implementation request's `Tech stack:` line marks accepted To Be
 * Overview entries as planned (Fizzy #2188). With marking off the prompt is
 * byte-identical to before.
 */
import { OVERVIEW_PLANNED_MARKER } from "@repo/database/src/project-overview-prompt-marking";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	findFirst: vi.fn(),
	markPlanned: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: { userStory: { findFirst: m.findFirst } },
	markPlannedOverviewFieldsForPrompt: m.markPlanned,
}));
vi.mock("../target-branch", () => ({
	resolveRunTargetBranch: vi.fn(async () => "main"),
}));
vi.mock("../../../lib/lifecycle-dispatcher", () => ({
	dispatchLifecycleEvent: vi.fn(),
}));
vi.mock("../../../lib/coding-execution/get-provider", () => ({
	getCodingExecutionProvider: vi.fn(),
}));

import { buildImplementationPrompt } from "../index";

const story = (techStack: string[]) => ({
	identifier: "F-1",
	title: "CSV export",
	description: "Export the table.",
	acceptanceCriteria: null,
	tasks: [],
	project: {
		name: "Example Project",
		description: "Example description",
		techStack,
		repositoryUrl: null,
		defaultBranch: "main",
		organizationId: "row-org",
	},
});

const build = () =>
	buildImplementationPrompt({
		storyId: "story-1",
		projectId: "project-1",
		userId: "user-1",
		organizationId: "input-org",
		repositoryOwner: "example-org",
		repositoryName: "example-repo",
	} as Parameters<typeof buildImplementationPrompt>[0]);

beforeEach(() => {
	vi.clearAllMocks();
	m.markPlanned.mockImplementation(async (fields: unknown) => fields);
});

describe("buildImplementationPrompt planned marking (Fizzy #2188)", () => {
	it("keeps today's prompt with marking off", async () => {
		m.findFirst.mockResolvedValue(story(["React", "Kubernetes"]));
		expect(await build()).toBe(
			[
				"# Implementation Request",
				"",
				"## Project: Example Project",
				"Example description",
				"\nTech stack: React, Kubernetes",
				"",
				"## Feature: F-1 - CSV export",
				"Export the table.",
				"",
				"## Execution Context",
				"Repository: example-org/example-repo",
				"Target branch: main",
				"",
				"## Instructions",
				"Implement the feature described above.",
				"Write clean, well-tested code following the project's existing patterns.",
				"Run relevant unit tests and type-checks to verify your implementation before committing.",
				"Stage and commit your changes on the current feature worktree branch, push the branch to origin, and open a GitHub Pull Request targeting `main` (for example using `gh pr create --base main --fill` or `gh pr create`).",
				"Include the opened Pull Request URL (`https://github.com/<owner>/<repo>/pull/<number>`) and a concise summary of what was implemented and validated in your final response.",
			].join("\n"),
		);
	});

	it("marks only the To Be entry, using the project row's organization", async () => {
		m.findFirst.mockResolvedValue(story(["React", "Kubernetes"]));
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
		const prompt = await build();
		expect(prompt).toContain(
			`\nTech stack: React, Kubernetes ${OVERVIEW_PLANNED_MARKER}\n`,
		);
		expect(prompt.split(OVERVIEW_PLANNED_MARKER)).toHaveLength(2);
		expect(m.markPlanned).toHaveBeenCalledWith(
			expect.objectContaining({ techStack: ["React", "Kubernetes"] }),
			{ projectId: "project-1", organizationId: "row-org" },
		);
	});
});
