import { db } from "@repo/database/prisma/client";
import { untrustedBlock } from "../shared/untrusted";
import { loadPrototypeRunAccess } from "./run-access";

const MAX_SECTION_CHARS = 6_000;

function bounded(text: string): string {
	const trimmed = text.trim();
	return trimmed.length > MAX_SECTION_CHARS
		? `${trimmed.slice(0, MAX_SECTION_CHARS)}…`
		: trimmed;
}

export interface AssemblePrototypeContextInput {
	runId: string;
}

/**
 * The material a prototype is generated from (Fizzy #2611): the feature, the
 * requester's idea and a short project description, each fenced as untrusted
 * data and bounded.
 *
 * Deliberately not `buildProjectContextBlock`: that block tells the model to
 * call retrieval tools, and a prototype generation has none.
 */
export async function assemblePrototypeContext(
	input: AssemblePrototypeContextInput,
): Promise<string> {
	const access = await loadPrototypeRunAccess(input.runId);
	const project = await db.project.findUnique({
		where: { id: access.projectId },
		select: { name: true, description: true, techStack: true },
	});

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
		projectLines.length > 0
			? untrustedBlock("fabric-project", bounded(projectLines.join("\n")))
			: null,
	].filter((section): section is string => section !== null);

	return sections.join("\n\n");
}
