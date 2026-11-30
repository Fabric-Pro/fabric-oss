import { ORPCError } from "@orpc/client";
import { canEditWorkspace, db } from "@repo/database";

export async function validateWorkspaceTargets(
	config: Record<string, unknown> | null | undefined,
	organizationId: string | undefined,
	userId: string,
): Promise<string[] | undefined> {
	const value = config?.workspaceIds;
	if (value === undefined) {
		return undefined;
	}
	if (
		!Array.isArray(value) ||
		value.some((id) => typeof id !== "string" || !id)
	) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Workspace IDs must be an array of non-empty strings",
		});
	}
	if (!organizationId) {
		throw new ORPCError("FORBIDDEN", {
			message: "An organization is required for workspace targets",
		});
	}
	const ids = [...new Set(value as string[])];
	if (ids.length) {
		const workspaces = await db.workspace.findMany({
			where: { id: { in: ids }, organizationId },
			select: { id: true },
		});
		if (workspaces.length !== ids.length) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Workspace targets must belong to the connection organization",
			});
		}
		for (const workspaceId of ids) {
			if (!(await canEditWorkspace(workspaceId, userId))) {
				throw new ORPCError("FORBIDDEN", {
					message: "You cannot edit one or more workspace targets",
				});
			}
		}
	}
	return value as string[];
}
