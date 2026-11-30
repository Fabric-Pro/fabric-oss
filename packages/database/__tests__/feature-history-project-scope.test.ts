import { expect, it, vi } from "vitest";

const projectId = "example-project";
const storyId = "example-story";
const organizationId = "example-org";

const db = vi.hoisted(() => ({
	featureVersion: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
	decisionLogEntry: { findMany: vi.fn() },
}));

vi.mock("../prisma/client", () => ({ db, Prisma: {} }));

import { listDecisionLogThreads } from "../prisma/queries/feature-maturation";
import {
	getFeatureVersion,
	getFeatureVersions,
} from "../prisma/queries/projects/feature-versions";

const rows = [
	{ id: "example-local", storyId, projectId, version: 1 },
	{
		id: "example-other-story",
		storyId: "example-other",
		projectId,
		version: 1,
	},
	{
		id: "example-other-project",
		storyId: "example-foreign-story",
		projectId: "example-other",
		version: 1,
	},
];

type Scope = {
	storyId?: string;
	userStoryId?: string;
	story?: { projectId: string };
	version?: number;
};

function find({ where }: { where: Scope }) {
	const requestedStoryId = where.storyId ?? where.userStoryId;
	return rows.filter(
		(row) =>
			(requestedStoryId === undefined ||
				row.storyId === requestedStoryId) &&
			(where.story === undefined ||
				row.projectId === where.story.projectId) &&
			(where.version === undefined || row.version === where.version),
	);
}

it("lists and counts versions for the selected story and project", async () => {
	db.featureVersion.findMany.mockImplementation(find);
	db.featureVersion.count.mockImplementation((query) => find(query).length);
	const result = await getFeatureVersions(storyId, projectId);
	expect(result.versions.map((row) => row.id)).toEqual(["example-local"]);
	expect(result.total).toBe(1);
	const foreign = await getFeatureVersions(
		"example-foreign-story",
		projectId,
	);
	expect(foreign.versions).toEqual([]);
	expect(foreign.total).toBe(0);
});

it("reads a specific version only within the selected story and project", async () => {
	db.featureVersion.findFirst.mockImplementation(
		(query) => find(query).at(-1) ?? null,
	);
	expect((await getFeatureVersion(storyId, 1, projectId))?.id).toBe(
		"example-local",
	);
	expect(
		await getFeatureVersion("example-foreign-story", 1, projectId),
	).toBeNull();
});

it("lists decision threads for the selected story and project", async () => {
	db.decisionLogEntry.findMany.mockImplementation((query) =>
		find(query).map((row) => ({ ...row, parentId: null })),
	);
	const args = {
		tenantFilter: { organizationId, userId: "example-user" },
		userStoryId: storyId,
		projectId,
	};
	const threads = await listDecisionLogThreads(args);
	expect(threads.map(({ root }) => root.id)).toEqual(["example-local"]);
	expect(
		await listDecisionLogThreads({
			...args,
			userStoryId: "example-foreign-story",
		}),
	).toEqual([]);
});
