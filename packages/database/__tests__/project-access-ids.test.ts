import { beforeEach, expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock("../prisma/client", () => ({
	db: {
		project: { findFirst: query, findUnique: query },
		projectMember: { findFirst: query, findUnique: query },
		member: { findFirst: query, findUnique: query },
	},
}));

import * as projects from "../prisma/queries/projects/projects";

const projectId = "example-project";
const userId = "example-user";
const invalidIds = [{ in: ["example-project"] }, [], "", null, undefined];

const accessReaders = [
	projects.getProjectAccessById,
	projects.getProjectSummaryById,
	projects.getProjectById,
	projects.getProjectByIdForExternalApi,
	projects.getProjectNameById,
	projects.getProjectAccessContext,
	projects.getProjectRole,
	projects.getProjectMemberRole,
	projects.resolveProjectAccess,
] as const;

const accessPredicates = [
	projects.hasProjectAccess,
	projects.canEditProject,
	projects.canUpdateProjectDocuments,
	projects.canEditProjectSettings,
	projects.canReadProjectInstructions,
	projects.canCreateArchitectureDecisions,
	projects.canCreateProjectInstructions,
	projects.canUpdateProjectInstructions,
	projects.canCreateProjectStory,
	projects.canCreateProjectContexts,
	projects.canUpdateProjectStory,
] as const;

const checks = [
	...accessReaders.map((check) => ({
		name: check.name,
		check,
		denied: null,
	})),
	...accessPredicates.map((check) => ({
		name: check.name,
		check,
		denied: false,
	})),
	{
		name: "authorMaySettleDecisions",
		check: (project: string, user: string) =>
			projects.authorMaySettleDecisions(user, project, "example-org"),
		denied: false,
	},
];

beforeEach(() => vi.clearAllMocks());

it.each(checks)(
	"$name refuses invalid project and user IDs without querying",
	async ({ check, denied }) => {
		for (const invalid of invalidIds) {
			const id = invalid as string;
			expect(await check(id, userId)).toBe(denied);
			expect(await check(projectId, id)).toBe(denied);
			expect(query).not.toHaveBeenCalled();
		}
	},
);

it.each(invalidIds.map((id) => ({ id })))(
	"isProjectSoftDeleted refuses $id without querying",
	async ({ id }) => {
		expect(await projects.isProjectSoftDeleted(id as string)).toBe(false);
		expect(query).not.toHaveBeenCalled();
	},
);
