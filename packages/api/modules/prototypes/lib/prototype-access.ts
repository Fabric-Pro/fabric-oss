import { ORPCError } from "@orpc/client";
import { db, isFeatureEnabled, projectPlacementRefusal } from "@repo/database";

/**
 * The organization a prototype request runs in, and the checks every
 * prototype procedure shares (Fizzy #2611).
 *
 * The organization is the caller's session's (or, on the MCP gateway, the
 * project's host the session may reach), never the input's. The project must
 * belong to it (another organization's project reads as not found), the
 * PROTOTYPE_SANDBOX flag must be on for it, and the caller must be able to add
 * a page to the project: the same placement rule the worker re-checks before
 * it writes one, so a run is never started that the worker would refuse.
 */
export async function assertPrototypeProjectAccess(input: {
	organizationId: string | null;
	userId: string;
	projectId: string;
}): Promise<{ organizationId: string }> {
	const { organizationId } = input;
	const project = organizationId
		? await db.project.findUnique({
				where: { id: input.projectId },
				select: { organizationId: true },
			})
		: null;
	if (!organizationId || project?.organizationId !== organizationId) {
		throw new ORPCError("NOT_FOUND", { message: "Project not found" });
	}

	if (!(await isFeatureEnabled("PROTOTYPE_SANDBOX", organizationId))) {
		throw new ORPCError("FORBIDDEN", {
			message: "Prototypes are not enabled for this organization.",
		});
	}

	const refusal = await projectPlacementRefusal({
		userId: input.userId,
		organizationId,
		projectId: input.projectId,
	});
	if (refusal === "not_found") {
		throw new ORPCError("NOT_FOUND", { message: "Project not found" });
	}
	if (refusal === "not_editable") {
		throw new ORPCError("FORBIDDEN", {
			message: "You can view this project but not add pages to it.",
		});
	}

	return { organizationId };
}
