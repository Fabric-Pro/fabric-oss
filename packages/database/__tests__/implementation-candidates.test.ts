import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	createMany: vi.fn(),
	updateMany: vi.fn(),
	findMany: vi.fn(),
	repositories: vi.fn(),
}));
vi.mock("../prisma/client", () => ({
	db: {
		storyImplementationCandidate: mocks,
		projectRepositoryIntegration: { findMany: mocks.repositories },
	},
}));

import {
	dismissStoryImplementationCandidate,
	listStoryImplementationCandidates,
	saveStoryImplementationCandidate,
} from "../prisma/queries/story-implementation-candidates";
import { implementationScopeHash } from "../src/implementation-scope";

const story = {
	id: "story",
	identifier: "F-001",
	title: "Example",
	description: "Scope",
	acceptanceCriteria: "Result",
	kind: "FEATURE",
	draftingStage: "DRAFT",
	createdAt: new Date("2026-11-01T00:00:00Z"),
	lastEditedAt: null,
};
const evidence = {
	projectId: "project",
	storyId: "story",
	codingRunId: "run",
	integrationId: "repository",
	repositoryOwner: "example-org",
	repositoryName: "example-repo",
	integrationBranch: "integration",
	pullRequestNumber: 42,
	pullRequestUrl: "https://github.com/example-org/example-repo/pull/42",
	mergeCommitSha: "a".repeat(40),
	mergedAt: new Date("2026-11-20T00:00:00Z"),
	scopeHash: implementationScopeHash(story),
	scopeEditedAt: story.createdAt,
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.findMany.mockResolvedValue([
		{ id: "candidate", dismissedAt: null, ...evidence, story },
	]);
	mocks.repositories.mockResolvedValue([
		{
			id: "repository",
			repositoryOwner: "example-org",
			repositoryName: "example-repo",
			defaultBranch: "integration",
		},
	]);
	mocks.updateMany.mockResolvedValue({ count: 1 });
});

describe("implementation candidate state", () => {
	it("preserves a newer flag against a delayed old dismissal and repeat scans", async () => {
		let stored: typeof evidence & { id: string; dismissedAt: Date | null } =
			{
				...evidence,
				id: "candidate",
				dismissedAt: null,
			};
		mocks.createMany.mockResolvedValue({ count: 0 });
		mocks.updateMany.mockImplementation(
			async (args: {
				where: {
					projectId: string;
					mergeCommitSha?: string;
					mergedAt: Date | { lt: Date };
				};
				data: Partial<typeof stored>;
			}) => {
				const beforeMerge = args.where.mergedAt;
				const matches =
					args.where.projectId === stored.projectId &&
					(beforeMerge instanceof Date
						? stored.dismissedAt === null &&
							stored.mergeCommitSha ===
								args.where.mergeCommitSha &&
							stored.mergedAt.getTime() === beforeMerge.getTime()
						: stored.mergedAt < beforeMerge.lt);
				if (!matches) {
					return { count: 0 };
				}
				stored = { ...stored, ...args.data };
				return { count: 1 };
			},
		);
		const later = {
			...evidence,
			mergeCommitSha: "b".repeat(40),
			mergedAt: new Date("2026-11-22T00:00:00Z"),
		};
		await saveStoryImplementationCandidate(later);
		expect(
			await dismissStoryImplementationCandidate({
				projectId: "project",
				organizationId: "org",
				candidateId: "candidate",
				mergeCommitSha: evidence.mergeCommitSha,
				mergedAt: evidence.mergedAt,
			}),
		).toEqual({ dismissed: false });
		await saveStoryImplementationCandidate(evidence);
		expect(stored.mergeCommitSha).toBe(later.mergeCommitSha);
		await dismissStoryImplementationCandidate({
			projectId: "project",
			organizationId: "org",
			candidateId: "candidate",
			mergeCommitSha: later.mergeCommitSha,
			mergedAt: later.mergedAt,
		});
		await saveStoryImplementationCandidate(later);
		expect(stored.dismissedAt).toBeInstanceOf(Date);
	});

	it("keeps same and older evidence from reviving a dismissal", async () => {
		await saveStoryImplementationCandidate(evidence);
		expect(mocks.createMany).toHaveBeenCalledWith({
			data: [evidence],
			skipDuplicates: true,
		});
		expect(mocks.updateMany).toHaveBeenCalledWith({
			where: {
				storyId: "story",
				projectId: "project",
				mergedAt: { lt: evidence.mergedAt },
			},
			data: { ...evidence, dismissedAt: null },
		});
	});

	it("compares the rendered merge identity when dismissing and no-ops on retry", async () => {
		mocks.updateMany
			.mockResolvedValueOnce({ count: 1 })
			.mockResolvedValueOnce({ count: 0 });
		const input = {
			projectId: "project",
			organizationId: "org",
			candidateId: "candidate",
			mergeCommitSha: evidence.mergeCommitSha,
			mergedAt: evidence.mergedAt,
		};
		expect(await dismissStoryImplementationCandidate(input)).toEqual({
			dismissed: true,
		});
		expect(await dismissStoryImplementationCandidate(input)).toEqual({
			dismissed: false,
		});
		expect(mocks.updateMany).toHaveBeenLastCalledWith({
			where: {
				id: "candidate",
				projectId: "project",
				project: { organizationId: "org" },
				mergeCommitSha: evidence.mergeCommitSha,
				mergedAt: evidence.mergedAt,
				dismissedAt: null,
			},
			data: { dismissedAt: expect.any(Date) },
		});
	});

	it("lists scoped current evidence without returning full work-item content", async () => {
		const result = await listStoryImplementationCandidates(
			"project",
			"org",
		);
		expect(result).toHaveLength(1);
		expect(result[0].story).toEqual({
			id: story.id,
			identifier: story.identifier,
			title: story.title,
			kind: story.kind,
		});
		expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({
			projectId: "project",
			project: { status: "ACTIVE" },
			dismissedAt: null,
			story: { status: { isFinal: false } },
		});
		expect(mocks.repositories.mock.calls[0][0].where).toMatchObject({
			projectId: "project",
			provider: "GITHUB",
			status: "ACTIVE",
		});
	});

	it("hides scope edits, including an edit reverted to its prior wording", async () => {
		mocks.findMany.mockResolvedValueOnce([
			{
				id: "candidate",
				...evidence,
				story: { ...story, title: "New scope" },
			},
		]);
		expect(
			await listStoryImplementationCandidates("project", "org"),
		).toEqual([]);
		mocks.findMany.mockResolvedValueOnce([
			{
				id: "candidate",
				...evidence,
				story: {
					...story,
					lastEditedAt: new Date("2026-11-21T00:00:00Z"),
				},
			},
		]);
		expect(
			await listStoryImplementationCandidates("project", "org"),
		).toEqual([]);
	});

	it("hides disconnected repositories and changed monitored branches", async () => {
		mocks.repositories
			.mockResolvedValueOnce([])
			.mockResolvedValueOnce([
				{ id: "repository", defaultBranch: "other" },
			]);
		expect(
			await listStoryImplementationCandidates("project", "org"),
		).toEqual([]);
		expect(
			await listStoryImplementationCandidates("project", "org"),
		).toEqual([]);
	});
});
