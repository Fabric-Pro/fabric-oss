/**
 * Whether a connected transcript folder may still be read, and with which
 * Microsoft connection: the checks the folder sync (Fizzy #3507) and the
 * recordings transcription (Fizzy #3634) both make before reading anything.
 *
 * Lives in ./lib so the activities barrel never exposes it as an activity.
 */

import {
	canCreateProjectContexts,
	db,
	resolveOwnWorkflowIntegrationForProvider,
} from "@repo/database";

export const RECONNECT =
	"The Microsoft connection that reads this folder has stopped working. Reconnect the folder to keep importing from it.";
export const NO_LONGER_ALLOWED =
	"The person who connected this folder can no longer add context to this project. Reconnect it as someone who can.";

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The Microsoft connection of the person who connected the folder, and theirs
 * only. The tool would otherwise fall back to a connection shared with the
 * organization, and read the folder as somebody else.
 */
export async function connectorConnectionId(folder: {
	userId: string;
	organizationId: string | null;
}): Promise<string | null> {
	const own = await resolveOwnWorkflowIntegrationForProvider(
		"MICROSOFT_GRAPH",
		folder.userId,
		folder.organizationId,
	);
	return own?.id ?? null;
}

/** May this folder's connector still add context to its project? */
export async function connectorMayImport(folder: {
	projectId: string;
	userId: string;
	organizationId: string | null;
}): Promise<boolean> {
	const project = await db.project.findUnique({
		where: { id: folder.projectId },
		select: { organizationId: true },
	});
	return (
		!!project &&
		project.organizationId === folder.organizationId &&
		(await canCreateProjectContexts(folder.projectId, folder.userId))
	);
}
