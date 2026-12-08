/**
 * Whether the person a category fill runs for may still change the
 * project's work items. The API, CLI and MCP checked it when the run started;
 * an activity reads and writes the project's items on its own, later and
 * possibly after a role change, so it asks again before each read and write.
 */
import { canUpdateProjectStory, db } from "@repo/database";

export const ACCESS_REVOKED_MESSAGE =
	"You no longer have permission to change this project's work items.";

export async function mayChangeProjectStories(input: {
	projectId: string;
	organizationId: string | null;
	userId: string;
}): Promise<boolean> {
	const project = await db.project.findUnique({
		where: { id: input.projectId },
		select: { organizationId: true },
	});
	// The tenant is the project's own organization; a run that names another
	// one (the project moved, or the input was not the project's) stops.
	if (!project || project.organizationId !== input.organizationId) {
		return false;
	}
	return canUpdateProjectStory(input.projectId, input.userId);
}
