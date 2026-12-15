/**
 * Accepted To Be Overview entries reach the orchestrator, direct chat and the
 * trigger system marked as planned (Fizzy #2188).
 *
 * `getProjectMetadataActivity` is the one load behind all three: the
 * orchestrator formats its result in workflow code, and
 * `buildProjectContextBlock` formats it for direct chat and the trigger
 * system. It marks the values right after the read, with the organization
 * that owns the project row, so no formatter and no workflow changes. With
 * the flag off the loader hands back the same fields and every output is
 * what it was.
 *
 * The prompt activities format a `projectContext` their caller loaded; the
 * caller (document generation) marks it, and the RAG rule that drops the
 * features still applies to marked values.
 */

import { OVERVIEW_PLANNED_MARKER } from "@repo/database/src/project-overview-prompt-marking";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	projectFindFirst: vi.fn(),
	contextAvailability: vi.fn(),
	repositoryRoles: vi.fn(),
	markPlanned: vi.fn(),
	getPromptById: vi.fn(),
}));

vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/database")>()),
	db: {
		project: { findFirst: mocks.projectFindFirst },
		storyCategory: { findMany: vi.fn(async () => []) },
		userStory: { count: vi.fn(async () => 0) },
	},
	getProjectContextAvailability: mocks.contextAvailability,
	getProjectRepositoryRoles: mocks.repositoryRoles,
	getProjectRepositoryBranch: vi.fn(async () => null),
	markPlannedOverviewFieldsForPrompt: mocks.markPlanned,
}));

vi.mock("@repo/database/prisma/queries/prompts", () => ({
	getPromptById: mocks.getPromptById,
	incrementPromptUsage: vi.fn(async () => undefined),
}));

vi.mock("@temporalio/activity", async (importOriginal) => ({
	...(await importOriginal<typeof import("@temporalio/activity")>()),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { getProjectMetadataActivity } from "../project-metadata";
import { renderPromptWithContext } from "../prompt-activities";
import { buildProjectContextBlock } from "../shared/project-context-block";

const OWNING_ORG = "example-owner-org";
const SESSION_ORG = "example-session-org";
const tenant = { userId: "example-user", organizationId: SESSION_ORG };

const PROJECT_ROW = {
	id: "example-project",
	organizationId: OWNING_ORG,
	name: "Example storefront",
	description: "An online shop for example goods.",
	goals: "Ship a mobile checkout.",
	techStack: ["React", "Kubernetes", "Postgres"],
	features: ["Checkout", "Wishlists"],
	status: "ACTIVE",
	repositoryUrl: null,
	defaultBranch: "main",
	codeAnalysisStatus: null,
	_count: { contexts: 3, documents: 2 },
};

const PLANNED_KUBERNETES = `Kubernetes ${OVERVIEW_PLANNED_MARKER}`;

/** The loader with the flag off: the same fields, untouched. */
async function flagOff<T>(fields: T): Promise<T> {
	return fields;
}

/** The loader with the flag on and Kubernetes accepted as To Be. */
async function kubernetesPlanned<
	T extends { techStack?: readonly string[] | null },
>(fields: T): Promise<T> {
	return {
		...fields,
		techStack: fields.techStack?.map((entry) =>
			entry === "Kubernetes"
				? `${entry} ${OVERVIEW_PLANNED_MARKER}`
				: entry,
		),
	};
}

/** The row as Prisma returns it for `select`: only the selected keys. */
function selected(select: Record<string, unknown>) {
	return Object.fromEntries(
		Object.entries(PROJECT_ROW).filter(([key]) => select[key]),
	);
}

function countOf(text: string, part: string): number {
	return text.split(part).length - 1;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.projectFindFirst.mockImplementation(
		async ({ select }: { select: Record<string, unknown> }) =>
			selected(select),
	);
	mocks.contextAvailability.mockResolvedValue({
		hasCodebase: false,
		codebaseState: "not-connected",
		transcriptCount: 0,
		fileCount: 0,
		integrationCount: 0,
		teamsCount: 0,
		slackCount: 0,
		websiteSources: 0,
	});
	mocks.repositoryRoles.mockResolvedValue([]);
	mocks.markPlanned.mockImplementation(flagOff);
});

describe("getProjectMetadataActivity marks planned entries (Fizzy #2188)", () => {
	it("returns today's metadata with the flag off", async () => {
		const result = await getProjectMetadataActivity(
			"example-project",
			tenant,
		);

		expect(result).toEqual({
			id: "example-project",
			name: "Example storefront",
			description: "An online shop for example goods.",
			goals: "Ship a mobile checkout.",
			techStack: ["React", "Kubernetes", "Postgres"],
			features: ["Checkout", "Wishlists"],
			status: "ACTIVE",
			repositoryUrl: null,
			defaultBranch: "main",
			codeAnalysisStatus: null,
			_count: { contexts: 3, documents: 2 },
			repositoryUrls: [],
			repositoryRoles: [],
			contextCount: 3,
			documentCount: 2,
			workItemCategories: null,
			hasCodeAnalysis: false,
			hasCodebase: false,
			codebaseState: "not-connected",
			transcriptCount: 0,
			fileCount: 0,
			integrationCount: 0,
			teamsCount: 0,
			slackCount: 0,
			websiteSources: 0,
		});
	});

	it("asks the loader with the organization that owns the project row, never the session's", async () => {
		await getProjectMetadataActivity("example-project", tenant);

		expect(mocks.projectFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				select: expect.objectContaining({ organizationId: true }),
			}),
		);
		expect(mocks.markPlanned).toHaveBeenCalledTimes(1);
		expect(mocks.markPlanned).toHaveBeenCalledWith(
			expect.objectContaining({
				goals: PROJECT_ROW.goals,
				techStack: PROJECT_ROW.techStack,
				features: PROJECT_ROW.features,
			}),
			{ projectId: "example-project", organizationId: OWNING_ORG },
		);
	});

	it("returns the marked values with the flag on, in the same shape", async () => {
		mocks.markPlanned.mockImplementation(kubernetesPlanned);

		const result = await getProjectMetadataActivity(
			"example-project",
			tenant,
		);

		expect(result?.techStack).toEqual([
			"React",
			PLANNED_KUBERNETES,
			"Postgres",
		]);
		expect(result?.features).toEqual(["Checkout", "Wishlists"]);
		expect(result?.goals).toBe("Ship a mobile checkout.");
		// The recorded activity result keeps today's keys.
		expect(result).not.toHaveProperty("organizationId");
	});

	it("does not ask the loader when the project is not visible to the tenant", async () => {
		mocks.projectFindFirst.mockResolvedValue(null);

		await expect(
			getProjectMetadataActivity("example-project", tenant),
		).resolves.toBeNull();
		expect(mocks.markPlanned).not.toHaveBeenCalled();
	});
});

describe("buildProjectContextBlock (Fizzy #2188)", () => {
	it("renders today's project lines with the flag off", async () => {
		const block = await buildProjectContextBlock("example-project", tenant);

		expect(block?.split("\n").slice(0, 6)).toEqual([
			"<project_context>",
			"Project: Example storefront",
			"Description: An online shop for example goods.",
			"Goals: Ship a mobile checkout.",
			"Tech Stack: React, Kubernetes, Postgres",
			"Features: Checkout, Wishlists",
		]);
		expect(block).not.toContain(OVERVIEW_PLANNED_MARKER);
	});

	it("marks only the To Be entry on the Tech Stack line with the flag on", async () => {
		mocks.markPlanned.mockImplementation(kubernetesPlanned);

		const block = await buildProjectContextBlock("example-project", tenant);
		const lines = block?.split("\n") ?? [];
		const techLine = lines.find((line) => line.startsWith("Tech Stack:"));

		expect(techLine).toBe(
			`Tech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
		);
		expect(countOf(block ?? "", OVERVIEW_PLANNED_MARKER)).toBe(1);
		expect(lines).toContain("Features: Checkout, Wishlists");
	});
});

describe("renderPromptWithContext with a marked projectContext (Fizzy #2188)", () => {
	beforeEach(() => {
		mocks.getPromptById.mockResolvedValue({
			id: "example-prompt",
			format: "MARKDOWN",
			versions: [
				{
					id: "example-prompt-v1",
					version: 1,
					content: "Write the document.",
				},
			],
		});
	});

	function render(ragContexts: string[], techStack: string[]) {
		return renderPromptWithContext({
			promptId: "example-prompt",
			projectContext: {
				name: "Example storefront",
				goals: "Ship a mobile checkout.",
				techStack,
				features: ["Checkout", "Wishlists"],
				projectTypes: ["WEB_APP"],
			},
			ragContexts,
			userId: "example-user",
			organizationId: SESSION_ORG,
		});
	}

	it("renders today's project block without RAG contexts", async () => {
		const { rendered } = await render([], PROJECT_ROW.techStack);
		const block = rendered.slice(rendered.indexOf("\nProject Context:"));

		expect(block).toBe(
			[
				"",
				"Project Context:",
				"- Name: Example storefront",
				"",
				"- Goals: Ship a mobile checkout.",
				"- Tech Stack: React, Kubernetes, Postgres",
				"- Features: Checkout, Wishlists",
				"- Project Types: WEB_APP",
			].join("\n"),
		);
	});

	it("still omits the features when the project has RAG contexts, and carries the marker once", async () => {
		const { rendered } = await render(
			["The shop sells example goods to returning customers."],
			["React", PLANNED_KUBERNETES, "Postgres"],
		);

		expect(rendered).toContain(
			`- Tech Stack: React, ${PLANNED_KUBERNETES}, Postgres`,
		);
		expect(rendered).not.toContain("- Features:");
		expect(countOf(rendered, OVERVIEW_PLANNED_MARKER)).toBe(1);
	});
});
