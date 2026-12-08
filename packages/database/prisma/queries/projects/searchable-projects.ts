import {
	hasAllPermissions,
	ORG_ROLE_PERMISSIONS,
	type Permission,
	Permissions,
	PROJECT_ROLE_PERMISSIONS,
} from "@repo/permissions";
import { db, Prisma } from "../../client";

/** The most projects global search lists pages of. */
const PROJECT_LIMIT = 200;

interface SearchableProjectRow {
	id: string;
	name: string;
	projectTabConfig: unknown;
	projectTabPrefs: unknown;
	projectRole: string | null;
	organizationRole: string | null;
}

export interface SearchableProject {
	id: string;
	name: string;
	projectTabConfig: unknown;
	projectTabPrefs: unknown;
	permissions: readonly Permission[];
}

function grantedPermissions(row: SearchableProjectRow): readonly Permission[] {
	// The project grant wins over the organization role, as in
	// resolveEffectiveProjectPermissions.
	if (row.projectRole) {
		return (
			PROJECT_ROLE_PERMISSIONS[
				row.projectRole as keyof typeof PROJECT_ROLE_PERMISSIONS
			] ?? []
		);
	}
	if (row.organizationRole) {
		return (
			ORG_ROLE_PERMISSIONS[
				row.organizationRole as keyof typeof ORG_ROLE_PERMISSIONS
			] ?? []
		);
	}
	return [];
}

/**
 * The live, non-draft projects of one organization the caller can open, with
 * what the tab bar needs to tell which of their pages the caller sees. Uses
 * the same active-grant precedence as the roadmap search beside it.
 */
export async function listSearchableProjects(input: {
	organizationId: string;
	userId: string;
}): Promise<SearchableProject[]> {
	const rows = await db.$queryRaw<SearchableProjectRow[]>(Prisma.sql`
		SELECT p.id, p.name, p."projectTabConfig",
			pup."projectTabPrefs",
			pm.role::text AS "projectRole",
			om.role AS "organizationRole"
		FROM project p
		JOIN organization o ON o.id = p."organizationId" AND o."deletedAt" IS NULL
		LEFT JOIN project_member pm ON pm."projectId" = p.id
			AND pm."userId" = ${input.userId}
			AND pm."acceptedAt" IS NOT NULL
			AND (pm."expiresAt" IS NULL OR pm."expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
		LEFT JOIN member om ON om."organizationId" = o.id
			AND om."userId" = ${input.userId} AND p."userId" = om."userId"
		LEFT JOIN project_user_preference pup ON pup."projectId" = p.id
			AND pup."userId" = ${input.userId}
		WHERE p."organizationId" = ${input.organizationId}
			AND p."deletedAt" IS NULL AND p.status <> 'DRAFT'
			AND (pm.id IS NOT NULL OR om.id IS NOT NULL)
		ORDER BY LOWER(p.name), p.id
		LIMIT ${PROJECT_LIMIT}
	`);
	return rows.flatMap((row) => {
		const permissions = grantedPermissions(row);
		if (!hasAllPermissions(permissions, [Permissions.PROJECT_READ])) {
			return [];
		}
		return [
			{
				id: row.id,
				name: row.name,
				projectTabConfig: row.projectTabConfig,
				projectTabPrefs: row.projectTabPrefs,
				permissions,
			},
		];
	});
}
