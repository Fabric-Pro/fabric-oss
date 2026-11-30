import { db } from "@repo/database";
import type { RepositoryProvider } from "@repo/database/prisma/zod";

export function normalizeRoleTag(
	roleTag: string | null | undefined,
): string | null {
	return roleTag?.trim() || null;
}

export async function findRoleTagHolder(args: {
	projectId: string;
	roleTag: string;
	excludeIntegrationId?: string;
	excludeRepository?: {
		provider: RepositoryProvider;
		repositoryOwner: string;
		repositoryNames: string[];
	};
}) {
	const { projectId, roleTag, excludeIntegrationId, excludeRepository } =
		args;
	return db.projectRepositoryIntegration.findFirst({
		where: {
			projectId,
			roleTag: { equals: roleTag, mode: "insensitive" },
			...(excludeIntegrationId
				? { id: { not: excludeIntegrationId } }
				: {}),
			...(excludeRepository
				? {
						NOT: {
							provider: excludeRepository.provider,
							repositoryOwner: {
								equals: excludeRepository.repositoryOwner,
								mode: "insensitive",
							},
							OR: excludeRepository.repositoryNames.map(
								(name) => ({
									repositoryName: {
										equals: name,
										mode: "insensitive",
									},
								}),
							),
						},
					}
				: {}),
		},
		select: { id: true, repositoryOwner: true, repositoryName: true },
	});
}

export function roleTagTakenMessage(
	roleTag: string,
	holder: { repositoryOwner: string; repositoryName: string },
): string {
	return `The role tag "${roleTag}" is already assigned to ${holder.repositoryOwner}/${holder.repositoryName}`;
}

/** Message for a unique-index race on the role tag, or null when the error is something else. */
export async function roleTagConflictMessage(
	err: unknown,
	args: {
		projectId: string;
		roleTag: string | null;
		excludeIntegrationId?: string;
		excludeRepository?: Parameters<
			typeof findRoleTagHolder
		>[0]["excludeRepository"];
	},
): Promise<string | null> {
	if (!args.roleTag || (err as { code?: string })?.code !== "P2002") {
		return null;
	}
	const holder = await findRoleTagHolder({ ...args, roleTag: args.roleTag });
	return holder ? roleTagTakenMessage(args.roleTag, holder) : null;
}
