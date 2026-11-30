import { implementationScopeHash } from "../../src/implementation-scope";
import { TERMINAL_DRAFTING_STAGES } from "../../utils";
import { db } from "../client";
import type { Prisma } from "../generated/client";

const STORY_SELECT = {
	id: true,
	identifier: true,
	title: true,
	description: true,
	acceptanceCriteria: true,
	kind: true,
	draftingStage: true,
	lastEditedAt: true,
	createdAt: true,
} as const;

/** A shared review flag inherits tenancy from its project. Callers authorize that project. */
export async function listStoryImplementationCandidates(
	projectId: string,
	organizationId: string,
) {
	const rows = await db.storyImplementationCandidate.findMany({
		where: {
			projectId,
			project: { status: "ACTIVE", organizationId },
			dismissedAt: null,
			story: {
				draftingStage: { notIn: TERMINAL_DRAFTING_STAGES },
				status: { isFinal: false },
			},
		},
		include: { story: { select: STORY_SELECT } },
		orderBy: [{ mergedAt: "desc" }, { id: "asc" }],
		take: 100,
	});
	const repositories = await db.projectRepositoryIntegration.findMany({
		where: {
			projectId,
			project: { organizationId },
			id: { in: rows.map((row) => row.integrationId) },
			provider: "GITHUB",
			status: "ACTIVE",
		},
		select: {
			id: true,
			repositoryOwner: true,
			repositoryName: true,
			defaultBranch: true,
		},
	});
	return rows
		.filter((row) => {
			const repository = repositories.find(
				(repo) => repo.id === row.integrationId,
			);
			return (
				repository?.defaultBranch === row.integrationBranch &&
				repository.repositoryOwner.toLowerCase() ===
					row.repositoryOwner.toLowerCase() &&
				repository.repositoryName.toLowerCase() ===
					row.repositoryName.toLowerCase() &&
				implementationScopeHash(row.story) === row.scopeHash &&
				(row.story.lastEditedAt ?? row.story.createdAt).getTime() ===
					row.scopeEditedAt.getTime()
			);
		})
		.map(({ story, ...candidate }) => ({
			id: candidate.id,
			storyId: candidate.storyId,
			repositoryOwner: candidate.repositoryOwner,
			repositoryName: candidate.repositoryName,
			integrationBranch: candidate.integrationBranch,
			pullRequestNumber: candidate.pullRequestNumber,
			pullRequestUrl: candidate.pullRequestUrl,
			mergeCommitSha: candidate.mergeCommitSha,
			mergedAt: candidate.mergedAt,
			story: {
				id: story.id,
				identifier: story.identifier,
				title: story.title,
				kind: story.kind,
			},
		}));
}

/** A same-evidence retry never overwrites a dismissal; an older scan cannot replace a newer flag. */
export async function saveStoryImplementationCandidate(
	data: Prisma.StoryImplementationCandidateCreateManyInput,
) {
	await db.storyImplementationCandidate.createMany({
		data: [data],
		skipDuplicates: true,
	});
	await db.storyImplementationCandidate.updateMany({
		where: {
			storyId: data.storyId,
			projectId: data.projectId,
			mergedAt: { lt: data.mergedAt },
		},
		data: { ...data, dismissedAt: null },
	});
}

export async function dismissStoryImplementationCandidate(input: {
	projectId: string;
	organizationId: string;
	candidateId: string;
	mergeCommitSha: string;
	mergedAt: Date;
}) {
	const result = await db.storyImplementationCandidate.updateMany({
		where: {
			id: input.candidateId,
			projectId: input.projectId,
			project: { organizationId: input.organizationId },
			mergeCommitSha: input.mergeCommitSha,
			mergedAt: input.mergedAt,
			dismissedAt: null,
		},
		data: { dismissedAt: new Date() },
	});
	return { dismissed: result.count > 0 };
}
