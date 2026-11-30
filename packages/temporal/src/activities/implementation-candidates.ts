import { readGitHubPullRequestMerge } from "@repo/connectors";
import {
	db,
	implementationScopeHash,
	type Prisma,
	saveStoryImplementationCandidate,
	TERMINAL_DRAFTING_STAGES,
} from "@repo/database";
import { resolveFreshRepoToken } from "@repo/integrations/repo-auth";

const IMPLEMENTATION_SCAN_LOOKBACK_DAYS = 90;
const IMPLEMENTATION_SCAN_READ_LIMIT = 50;

/** Read-only provider checks create advisory flags; lifecycle writes stay in human procedures. */
export async function scanImplementationCandidates() {
	const now = new Date();
	const where = {
		kind: "IMPLEMENT",
		storyTaskId: null,
		implementationScopeHash: { not: null },
		pullRequestNumber: { not: null },
		pullRequestUrl: { not: null },
		organizationId: { not: null },
		createdAt: {
			gte: new Date(
				now.getTime() - IMPLEMENTATION_SCAN_LOOKBACK_DAYS * 86_400_000,
			),
		},
		project: {
			status: "ACTIVE",
			deletedAt: null,
			organization: { deletedAt: null },
		},
		story: {
			draftingStage: { notIn: TERMINAL_DRAFTING_STAGES },
			status: { isFinal: false },
		},
	} satisfies Prisma.CodingRunWhereInput;
	const total = await db.codingRun.count({ where });
	if (total === 0) {
		return { checked: 0, candidates: 0, unavailable: 0 };
	}
	// Rotate pages by UTC day so the oldest fixed batch cannot monopolize the cap.
	const page =
		Math.floor(now.getTime() / 86_400_000) %
		Math.ceil(total / IMPLEMENTATION_SCAN_READ_LIMIT);
	const runs = await db.codingRun.findMany({
		where,
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		skip: page * IMPLEMENTATION_SCAN_READ_LIMIT,
		take: IMPLEMENTATION_SCAN_READ_LIMIT,
		include: {
			project: { select: { organizationId: true, userId: true } },
			story: {
				select: {
					projectId: true,
					title: true,
					description: true,
					acceptanceCriteria: true,
					kind: true,
					lastEditedAt: true,
					createdAt: true,
				},
			},
		},
	});
	let checked = 0;
	let candidates = 0;
	let unavailable = 0;
	for (const run of runs) {
		const scopeEditedAt = run.story.lastEditedAt ?? run.story.createdAt;
		if (
			!run.organizationId ||
			!run.implementationScopeHash ||
			run.project.organizationId !== run.organizationId ||
			run.story.projectId !== run.projectId ||
			!run.repositoryOwner ||
			!run.repositoryName ||
			!run.pullRequestNumber ||
			scopeEditedAt > run.createdAt ||
			implementationScopeHash(run.story) !== run.implementationScopeHash
		) {
			continue;
		}
		const expectedUrl = `https://github.com/${run.repositoryOwner}/${run.repositoryName}/pull/${run.pullRequestNumber}`;
		const expectedRepository =
			`https://github.com/${run.repositoryOwner}/${run.repositoryName}`.toLowerCase();
		if (
			run.pullRequestUrl?.toLowerCase() !== expectedUrl.toLowerCase() ||
			run.repositoryUrl?.replace(/(?:\.git)?\/?$/, "").toLowerCase() !==
				expectedRepository
		) {
			continue;
		}
		const repository = await db.projectRepositoryIntegration.findFirst({
			where: {
				projectId: run.projectId,
				project: {
					organizationId: run.organizationId,
					status: "ACTIVE",
					deletedAt: null,
					organization: { deletedAt: null },
				},
				provider: "GITHUB",
				status: "ACTIVE",
				repositoryOwner: {
					equals: run.repositoryOwner,
					mode: "insensitive",
				},
				repositoryName: {
					equals: run.repositoryName,
					mode: "insensitive",
				},
			},
			select: {
				id: true,
				repositoryOwner: true,
				repositoryName: true,
				defaultBranch: true,
				repositoryUrl: true,
				configuredByUserId: true,
			},
		});
		if (!repository) {
			continue;
		}
		if (
			repository.repositoryUrl
				.replace(/(?:\.git)?\/?$/, "")
				.toLowerCase() !== expectedRepository
		) {
			continue;
		}
		const { token } = await resolveFreshRepoToken({
			integrationId: repository.id,
			projectId: run.projectId,
			userId: repository.configuredByUserId ?? run.project.userId,
			organizationId: run.organizationId,
			expectedRepository: {
				url: repository.repositoryUrl,
				organizationId: run.organizationId,
			},
		});
		if (!token) {
			unavailable++;
			continue;
		}
		checked++;
		const answer = await readGitHubPullRequestMerge({
			token,
			owner: repository.repositoryOwner,
			repo: repository.repositoryName,
			pullRequestNumber: run.pullRequestNumber,
			repositoryUrl: repository.repositoryUrl,
		});
		if (!answer.ok) {
			unavailable++;
			continue;
		}
		const merge = answer.merge;
		if (
			!merge ||
			merge.baseBranch !== repository.defaultBranch ||
			new Date(merge.mergedAt) < run.createdAt ||
			new Date(merge.mergedAt) > now
		) {
			continue;
		}
		await saveStoryImplementationCandidate({
			projectId: run.projectId,
			storyId: run.storyId,
			codingRunId: run.id,
			integrationId: repository.id,
			repositoryOwner: repository.repositoryOwner,
			repositoryName: repository.repositoryName,
			integrationBranch: repository.defaultBranch,
			pullRequestNumber: merge.pullRequestNumber,
			pullRequestUrl: merge.pullRequestUrl,
			mergeCommitSha: merge.mergeCommitSha,
			mergedAt: new Date(merge.mergedAt),
			scopeHash: run.implementationScopeHash,
			scopeEditedAt,
		});
		candidates++;
	}
	return { checked, candidates, unavailable };
}
