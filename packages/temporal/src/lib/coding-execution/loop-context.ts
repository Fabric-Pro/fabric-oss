import {
	canReadLoopDecisions,
	db,
	markPlannedOverviewFieldsForPrompt,
	Prisma,
} from "@repo/database";

type Source = {
	kind: "stack" | "decision" | "meeting-decision";
	ref: string;
	text: string;
};

// Preview and dispatch share eligibility rules. If a reference was withdrawn,
// fail the run instead of silently replacing an already reviewed excerpt.
export async function loopContextSources(
	projectId: string,
	storyId: string,
	organizationId: string,
	userId: string,
) {
	const story = await db.userStory.findFirst({
		where: { id: storyId, projectId, project: { organizationId } },
		select: {
			sourceMeetingTranscriptId: true,
			project: { select: { techStack: true, organizationId: true } },
		},
	});
	if (!story) {
		return null;
	}
	const sources: Source[] = [];
	// The reviewed stack marks accepted To Be tech as planned (Fizzy #2188),
	// scoped by the organization that owns the project row. The Loop
	// requirement check and the dispatch check compare snapshots against this
	// same marked join, so a flag or item-read fault throws (and the activity
	// retries) rather than returning an unmarked stack that reads as changed.
	// The size cap applies to the raw join, so marking never drops the source.
	const rawStack = story.project.techStack.join(", ").trim();
	const { techStack } = await markPlannedOverviewFieldsForPrompt(
		{ techStack: story.project.techStack },
		{
			projectId,
			organizationId: story.project.organizationId,
			strict: true,
		},
	);
	const stack = techStack.join(", ").trim();
	if (stack && rawStack.length <= 3000) {
		sources.push({ kind: "stack", ref: "tech-stack", text: stack });
	}
	if (await canReadLoopDecisions(projectId, userId)) {
		const eligible = {
			projectId,
			organizationId,
			status: "ACCEPTED" as const,
			deletedAt: null,
			supersededById: null,
		};
		const select = {
			identifier: true,
			title: true,
			decision: true,
			sourceKind: true,
			currentVersion: true,
		} as const;
		// Bound each query and reserve the front of the preview for this work
		// item. A busy project can have more than twenty global pins.
		const limit = 20;
		const [linked, shared] = await Promise.all([
			db.architectureDecision.findMany({
				where: {
					...eligible,
					sourceKind: "meeting_decision",
					sourceMetadata: {
						path: ["workItem", "id"],
						equals: storyId,
					},
				},
				select,
				orderBy: { identifier: "desc" },
				take: limit,
			}),
			db.architectureDecision.findMany({
				where: {
					...eligible,
					OR: [
						{ pinnedAt: { not: null } },
						...(story.sourceMeetingTranscriptId
							? [
									{
										sourceKind: "meeting_decision",
										AND: [
											{
												sourceMetadata: {
													path: ["transcriptId"],
													equals: story.sourceMeetingTranscriptId,
												},
											},
											{
												sourceMetadata: {
													path: ["workItem"],
													equals: Prisma.AnyNull,
												},
											},
										],
									},
								]
							: []),
					],
				},
				select,
				orderBy: [
					{ pinnedAt: { sort: "desc", nulls: "last" } },
					{ identifier: "asc" },
				],
				take: limit,
			}),
		]);
		const decisions = [...linked, ...shared];
		const seen = new Set<string>();
		for (const decision of decisions) {
			if (seen.size >= limit) {
				break;
			}
			if (seen.has(decision.identifier)) {
				continue;
			}
			const text = `${decision.title}\n${decision.decision}`.trim();
			const ref = `${decision.identifier}.v${decision.currentVersion}`;
			if (
				text.length <= 3000 &&
				text &&
				/^[A-Za-z0-9._-]{1,100}$/.test(ref)
			) {
				seen.add(decision.identifier);
				sources.push({
					kind:
						decision.sourceKind === "meeting_decision"
							? "meeting-decision"
							: "decision",
					ref,
					text,
				});
			}
		}
	}
	return sources;
}
