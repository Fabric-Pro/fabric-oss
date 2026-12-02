import {
	hasAllPermissions,
	ORG_ROLE_PERMISSIONS,
	type Permission,
	Permissions,
	PROJECT_ROLE_PERMISSIONS,
} from "@repo/permissions";
import { db, Prisma } from "../../client";
import { escapeLikeLiteral } from "./context-source-path";
import { normalizeStoryIdentifierQuery } from "./normalize-story-identifier-query";

const TEXT_RESULT_LIMIT = 20;

interface SearchInput {
	organizationId: string;
	userId: string;
	query: string;
	currentProjectId?: string;
}

interface SearchRow {
	id: string;
	projectId: string;
	projectName: string;
	title: string;
	identifier: string;
}

function roleList(
	grants: Record<string, readonly Permission[]>,
	required: readonly Permission[],
): Prisma.Sql {
	const roles = Object.entries(grants)
		.filter(([, granted]) => hasAllPermissions(granted, required))
		.map(([role]) => role);
	return roles.length > 0 ? Prisma.join(roles) : Prisma.empty;
}

const READ_PERMISSIONS = [Permissions.PROJECT_READ, Permissions.STORY_READ];
const PROJECT_ROLES = roleList(PROJECT_ROLE_PERMISSIONS, READ_PERMISSIONS);
const ORGANIZATION_ROLES = roleList(ORG_ROLE_PERMISSIONS, READ_PERMISSIONS);

function contains(value: string): string {
	return `%${escapeLikeLiteral(value)}%`;
}

function storyTextRank(query: string, tokens: string[]) {
	const literal = escapeLikeLiteral(query);
	return Prisma.sql`CASE
		WHEN s.identifier ILIKE ${literal} OR s."externalId" ILIKE ${literal} THEN 6
		ELSE 0
	END + CASE
		WHEN s.title ILIKE ${literal} THEN 5
		WHEN s.title ILIKE ${`${literal}%`} THEN 4
		WHEN s.title ILIKE ${`%${literal}%`} THEN 3
		WHEN s.title ILIKE ALL(ARRAY[${Prisma.join(tokens.map(contains))}]::text[]) THEN 2
		ELSE 0
	END`;
}

function storyTextMatches(tokens: string[]) {
	return Prisma.join(
		tokens.map((token) => {
			const needle = contains(token);
			const identifier = contains(
				normalizeStoryIdentifierQuery(token) || token,
			);
			return Prisma.sql`(s.title ILIKE ${needle}
				OR s.identifier ILIKE ${identifier}
				OR s."externalId" ILIKE ${needle}
				OR s.description ILIKE ${needle})`;
		}),
		" AND ",
	);
}

function storyNumberMatches(number: string) {
	const digits = `0*${number}`;
	const localId = `^(F-|B-|US-|TASK-)?${digits}$`;
	const externalId = `^#?${digits}$`;
	// Fizzy sync persists a stable card ID in externalId and the user-facing
	// card number in the URL. Match the exact card path on the Fizzy host.
	const fizzyUrl = `^https?://(app[.])?fizzy[.]do/([^/?#]+/)?cards/${digits}/?([?#].*)?$`;
	return Prisma.sql`(s.identifier ~* ${localId}
		OR s."externalId" ~ ${externalId}
		OR s."externalUrl" ~* ${fizzyUrl})`;
}

/** Search only roadmap items the caller can open within the selected organization. */
export async function searchRoadmapItems(input: SearchInput) {
	const query = input.query.trim();
	if (!query) {
		return [];
	}
	const ticketDigits = /^#?(\d+)$/.exec(query)?.[1];
	const ticketNumber = ticketDigits
		? ticketDigits.replace(/^0+/, "") || "0"
		: undefined;
	const tokens = [...new Set(query.split(/\s+/))];
	const rankOrder = ticketNumber
		? Prisma.empty
		: Prisma.sql`${storyTextRank(query, tokens)} DESC,`;
	const storyMatches = ticketNumber
		? storyNumberMatches(ticketNumber)
		: storyTextMatches(tokens);
	// Apply the same active-grant precedence as resolveEffectiveProjectPermissions.
	// Access checks and work-item reads use the same database snapshot.
	const rows = await db.$queryRaw<SearchRow[]>(Prisma.sql`
		SELECT s.id, p.id AS "projectId", p.name AS "projectName", s.title, s.identifier
		FROM user_story s
		JOIN project p ON p.id = s."projectId"
		JOIN organization o ON o.id = p."organizationId" AND o."deletedAt" IS NULL
		LEFT JOIN project_member pm ON pm."projectId" = p.id
			AND pm."userId" = ${input.userId}
			AND pm."acceptedAt" IS NOT NULL
			AND (pm."expiresAt" IS NULL OR pm."expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
		LEFT JOIN member om ON om."organizationId" = o.id
			AND om."userId" = ${input.userId} AND p."userId" = om."userId"
		WHERE p."organizationId" = ${input.organizationId}
			AND p."deletedAt" IS NULL AND p.status <> 'DRAFT'
			AND CASE WHEN pm.id IS NOT NULL
				THEN pm.role::text = ANY(ARRAY[${PROJECT_ROLES}]::text[])
				ELSE om.role = ANY(ARRAY[${ORGANIZATION_ROLES}]::text[])
			END
			AND NOT (s.kind = 'INITIATIVE' AND p."initiativesEnabled" = false)
			AND ${storyMatches}
		ORDER BY (p.id = ${input.currentProjectId ?? null}) DESC NULLS LAST,
			${rankOrder} LOWER(s.title), s.id
		${ticketNumber ? Prisma.empty : Prisma.sql`LIMIT ${TEXT_RESULT_LIMIT}`}
	`);

	return rows.map((row) => ({
		...row,
		...(ticketNumber ? { ticketNumber } : {}),
	}));
}
