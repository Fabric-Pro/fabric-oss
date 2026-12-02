import { createHash } from "node:crypto";
import { db } from "@repo/database";
import { z } from "zod";
import { readStoryPmCommentSource } from "../procedures/shared/pm-comments-context";

const MAX_LINKED_TICKETS = 6;
const MAX_COMMENTS_PER_TICKET = 5;
const pmCommentReference = /^pm:([^:]+):[0-9a-f]{64}$/;
const webUrl = z.url({ protocol: /^https?$/ });

export async function readPublishingPmComments({
	projectId,
	organizationId,
	userId,
	linkedStoryIds,
	references,
}: {
	projectId: string;
	organizationId: string | null;
	userId: string;
	linkedStoryIds: string[];
	/** Omit when discovering. On reads, resolve only recorded references. */
	references?: string[];
}) {
	const linked = new Set(linkedStoryIds);
	const referenced = references?.flatMap((reference) => {
		const id = pmCommentReference.exec(reference)?.[1];
		return id && linked.has(id) ? [id] : [];
	});
	const storyIds = [...new Set(referenced ?? linked)].slice(
		0,
		MAX_LINKED_TICKETS,
	);
	if (!storyIds.length) {
		return new Map<string, PublishingPmComment>();
	}
	const stories = await db.userStory.findMany({
		where: {
			id: { in: storyIds },
			projectId,
			project: { organizationId, status: "ACTIVE", deletedAt: null },
			externalId: { not: null },
			externalPmTarget: { not: null },
		},
		select: {
			id: true,
			identifier: true,
			externalId: true,
			externalUrl: true,
			externalPmTarget: true,
		},
	});
	const wanted = references ? new Set(references) : null;
	const results = await Promise.all(
		stories.map(async (story) => {
			if (!story.externalPmTarget || !story.externalId) {
				return [];
			}
			const source = await readStoryPmCommentSource(
				{
					projectId,
					userId,
					organizationId: organizationId ?? undefined,
					story,
				},
				story.externalPmTarget,
			);
			const url = webUrl.safeParse(story.externalUrl);
			const comments =
				source?.comments.filter(({ body }) => body.trim()) ?? [];
			return (
				wanted ? comments : comments.slice(0, MAX_COMMENTS_PER_TICKET)
			).flatMap(
				({
					body,
					author,
					createdAt,
				}): [string, PublishingPmComment][] => {
					const digest = createHash("sha256")
						.update(
							JSON.stringify([
								story.externalPmTarget,
								story.externalId,
								author,
								createdAt,
								body,
							]),
						)
						.digest("hex");
					const id = `pm:${story.id}:${digest}`;
					if (wanted && !wanted.has(id)) {
						return [];
					}
					const timestamp = createdAt ? new Date(createdAt) : null;
					return [
						[
							id,
							{
								context: body.slice(0, 1500),
								author,
								timestamp:
									timestamp &&
									Number.isFinite(timestamp.getTime())
										? timestamp
										: null,
								workItem: story.identifier,
								sourceUrl: url.success ? url.data : null,
								sourceSystem: source?.toolLabel ?? null,
							},
						],
					];
				},
			);
		}),
	);
	return new Map(results.flat());
}

interface PublishingPmComment {
	context: string;
	author: string | null;
	timestamp: Date | null;
	workItem: string;
	sourceUrl: string | null;
	sourceSystem: string | null;
}
