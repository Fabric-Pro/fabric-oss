import { markPlannedOverviewFieldsForPrompt } from "@repo/database";
import { db } from "@repo/database/prisma/client";
import { untrustedBlock } from "../shared/untrusted";
import { loadPrototypeRunAccess } from "./run-access";

const MAX_SECTION_CHARS = 6_000;
/** Room for every comment a new version may be built from. */
const MAX_FEEDBACK_CHARS = 30_000;

function bounded(text: string, max = MAX_SECTION_CHARS): string {
	const trimmed = text.trim();
	return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

export interface AssemblePrototypeContextInput {
	runId: string;
}

/**
 * The material a prototype is generated from (Fizzy #2611): the feature, the
 * requester's idea (for a new version, their note), the comments a new version
 * answers, and a short project description, each fenced as untrusted data and
 * bounded.
 *
 * Deliberately not `buildProjectContextBlock`: that block tells the model to
 * call retrieval tools, and a prototype generation has none.
 */
export async function assemblePrototypeContext(
	input: AssemblePrototypeContextInput,
): Promise<string> {
	const access = await loadPrototypeRunAccess(input.runId);
	const projectRow = await db.project.findUnique({
		where: { id: access.projectId },
		select: {
			name: true,
			description: true,
			techStack: true,
			organizationId: true,
		},
	});
	// Accepted To Be tech reaches the model marked as planned (Fizzy #2188),
	// scoped by the organization that owns the project row.
	const project = projectRow
		? await markPlannedOverviewFieldsForPrompt(projectRow, {
				projectId: access.projectId,
				organizationId: projectRow.organizationId,
			})
		: null;

	const projectLines = [
		project?.name ? `Project: ${project.name}` : null,
		project?.description ? `Description: ${project.description}` : null,
		project?.techStack?.length
			? `Tech stack: ${project.techStack.join(", ")}`
			: null,
	].filter((line): line is string => line !== null);

	const featureLines = [
		`${access.story.identifier}: ${access.story.title}`,
		access.story.description ? `\n${access.story.description}` : null,
		access.story.acceptanceCriteria
			? `\nAcceptance criteria:\n${access.story.acceptanceCriteria}`
			: null,
	].filter((line): line is string => line !== null);

	const sections = [
		untrustedBlock("fabric-feature", bounded(featureLines.join("\n"))),
		access.idea?.trim()
			? untrustedBlock("prototype-idea", bounded(access.idea))
			: null,
		access.iteration?.feedback.length
			? untrustedBlock(
					"page-comments",
					bounded(
						access.iteration.feedback
							.map((text) => `- ${text}`)
							.join("\n"),
						MAX_FEEDBACK_CHARS,
					),
				)
			: null,
		projectLines.length > 0
			? untrustedBlock("fabric-project", bounded(projectLines.join("\n")))
			: null,
	].filter((section): section is string => section !== null);

	return sections.join("\n\n");
}
