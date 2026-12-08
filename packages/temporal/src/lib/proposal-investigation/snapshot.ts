/**
 * The code state an investigation reads: one entry per indexed repository,
 * with the commit its code index holds. File and line references in the
 * findings are valid for these commits.
 */

import type { InvestigationSnapshot } from "@repo/agent-types";
import { db, getProjectCodeIndexes } from "@repo/database";

export async function loadCodeSnapshots(
	projectId: string,
): Promise<InvestigationSnapshot[]> {
	const indexes = (await getProjectCodeIndexes(projectId)).filter(
		(index) => index.commitSha,
	);
	if (indexes.length === 0) {
		return [];
	}
	const integrationIds = indexes
		.map((index) => index.repositoryIntegrationId)
		.filter((id): id is string => !!id);
	const [integrations, legacy] = await Promise.all([
		integrationIds.length > 0
			? db.projectRepositoryIntegration.findMany({
					where: { projectId, id: { in: integrationIds } },
					select: {
						id: true,
						repositoryOwner: true,
						repositoryName: true,
						repositoryUrl: true,
					},
				})
			: Promise.resolve([]),
		indexes.some((index) => index.repositoryIntegrationId === null)
			? db.project.findUnique({
					where: { id: projectId },
					select: {
						repositoryOwner: true,
						repositoryName: true,
						repositoryUrl: true,
					},
				})
			: Promise.resolve(null),
	]);
	const label = (
		repo:
			| {
					repositoryOwner: string | null;
					repositoryName: string | null;
					repositoryUrl: string | null;
			  }
			| null
			| undefined,
	): string =>
		repo?.repositoryOwner && repo.repositoryName
			? `${repo.repositoryOwner}/${repo.repositoryName}`
			: (repo?.repositoryUrl ?? "repository");
	const byId = new Map(integrations.map((row) => [row.id, row]));
	return indexes.map((index) => ({
		repository: label(
			index.repositoryIntegrationId
				? byId.get(index.repositoryIntegrationId)
				: legacy,
		),
		branch: index.branch,
		commitSha: index.commitSha,
	}));
}
