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
	/** Restrict matches to this project. */
	scopeProjectId?: string;
	/** Include closed work items, which the roadmap hides by default. */
	includeHidden?: boolean;
}

interface ProjectSearchInput {
	organizationId: string;
	userId: string;
	/** Partial project name; omit to list visited projects by recency. */
	query?: string;
	limit: number;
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
const PROJECT_ONLY = [Permissions.PROJECT_READ];
const PROJECT_READ_ROLES = roleList(PROJECT_ROLE_PERMISSIONS, PROJECT_ONLY);
const ORGANIZATION_READ_ROLES = roleList(ORG_ROLE_PERMISSIONS, PROJECT_ONLY);

/**
 * Joins and filter that keep only live projects of the organization the
 * caller can open, with the same active-grant precedence as
 * resolveEffectiveProjectPermissions. Expects the project aliased as `p`.
 */
function accessibleProjects(
	organizationId: string,
	userId: string,
	projectRoles: Prisma.Sql,
	organizationRoles: Prisma.Sql,
) {
	return {
		joins: Prisma.sql`JOIN organization o ON o.id = p."organizationId" AND o."deletedAt" IS NULL
		LEFT JOIN project_member pm ON pm."projectId" = p.id
			AND pm."userId" = ${userId}
			AND pm."acceptedAt" IS NOT NULL
			AND (pm."expiresAt" IS NULL OR pm."expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
		LEFT JOIN member om ON om."organizationId" = o.id
			AND om."userId" = ${userId} AND p."userId" = om."userId"`,
		where: Prisma.sql`p."organizationId" = ${organizationId}
			AND p."deletedAt" IS NULL AND p.status <> 'DRAFT'
			AND CASE WHEN pm.id IS NOT NULL
				THEN pm.role::text = ANY(ARRAY[${projectRoles}]::text[])
				ELSE om.role = ANY(ARRAY[${organizationRoles}]::text[])
			END`,
	};
}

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

function parseStoryQuery(rawQuery: string) {
	const query = rawQuery.trim();
	const ticketDigits = /^#?(\d+)$/.exec(query)?.[1];
	const ticketNumber = ticketDigits
		? ticketDigits.replace(/^0+/, "") || "0"
		: undefined;
	const tokens = [...new Set(query.split(/\s+/))];
	return { query, ticketNumber, tokens };
}

/**
 * Work items live on the Roadmap tab: a project whose admin override or the
 * caller's own preferences hide it shows none, as in
 * isProjectTabAllowedByPreferences. Expects the project aliased as `p`.
 */
function visibleRoadmap(userId: string) {
	return {
		joins: Prisma.sql`LEFT JOIN project_user_preference tab_pref ON tab_pref."projectId" = p.id
			AND tab_pref."userId" = ${userId}`,
		where: Prisma.sql`COALESCE(p."projectTabConfig" -> 'overrides' -> 'stories', 'true'::jsonb) <> 'false'::jsonb
			AND NOT COALESCE(tab_pref."projectTabPrefs" -> 'hidden' @> '["stories"]'::jsonb, false)`,
	};
}

/**
 * The roadmap items the caller can open that match the query. Expects the
 * work item aliased as `s` and its project as `p`.
 */
function matchingStories(input: SearchInput) {
	const { ticketNumber, tokens } = parseStoryQuery(input.query);
	// Access checks and work-item reads use the same database snapshot.
	const access = accessibleProjects(
		input.organizationId,
		input.userId,
		PROJECT_ROLES,
		ORGANIZATION_ROLES,
	);
	const scope = input.scopeProjectId
		? Prisma.sql`AND p.id = ${input.scopeProjectId}`
		: Prisma.empty;
	const roadmap = visibleRoadmap(input.userId);
	return Prisma.sql`FROM user_story s
		JOIN project p ON p.id = s."projectId"
		${access.joins}
		${roadmap.joins}
		WHERE ${access.where}
			AND ${roadmap.where}
			AND NOT (s.kind = 'INITIATIVE' AND p."initiativesEnabled" = false)
			${scope}
			AND ${ticketNumber ? storyNumberMatches(ticketNumber) : storyTextMatches(tokens)}`;
}

/** Search only roadmap items the caller can open within the selected organization. */
export async function searchRoadmapItems(input: SearchInput) {
	const { query, ticketNumber, tokens } = parseStoryQuery(input.query);
	if (!query) {
		return [];
	}
	const rankOrder = ticketNumber
		? Prisma.empty
		: Prisma.sql`${storyTextRank(query, tokens)} DESC,`;
	// Closed items stay hidden, as on the roadmap, until the caller asks.
	const visibility = input.includeHidden
		? Prisma.empty
		: Prisma.sql`AND s."draftingStage" <> 'CLOSED'`;
	// The caller asked to see hidden matches, so the result limit must not
	// cut them off.
	const hiddenFirst = input.includeHidden
		? Prisma.sql`(s."draftingStage" = 'CLOSED') DESC,`
		: Prisma.empty;
	const rows = await db.$queryRaw<(SearchRow & { hidden: boolean })[]>(
		Prisma.sql`
		SELECT s.id, p.id AS "projectId", p.name AS "projectName", s.title, s.identifier,
			s."draftingStage" = 'CLOSED' AS hidden
		${matchingStories(input)}
			${visibility}
		ORDER BY ${hiddenFirst} (p.id = ${input.currentProjectId ?? null}) DESC NULLS LAST,
			${rankOrder} LOWER(s.title), s.id
		${ticketNumber ? Prisma.empty : Prisma.sql`LIMIT ${TEXT_RESULT_LIMIT}`}
	`,
	);

	return rows.map((row) => ({
		...row,
		...(ticketNumber ? { ticketNumber } : {}),
	}));
}

/** How many closed roadmap items the caller can open match the query. */
export async function countHiddenRoadmapItems(input: SearchInput) {
	if (!input.query.trim()) {
		return 0;
	}
	const [row] = await db.$queryRaw<{ count: bigint }[]>(Prisma.sql`
		SELECT COUNT(*) AS count
		${matchingStories(input)}
			AND s."draftingStage" = 'CLOSED'
	`);
	return Number(row?.count ?? 0);
}

/**
 * Projects the caller can open in the organization, most recently visited
 * first. Projects never visited follow in name order.
 */
export async function searchProjects(input: ProjectSearchInput) {
	const query = input.query?.trim();
	const access = accessibleProjects(
		input.organizationId,
		input.userId,
		PROJECT_READ_ROLES,
		ORGANIZATION_READ_ROLES,
	);
	// Without a name to match, list only projects the user has visited.
	const nameMatch = query
		? Prisma.sql`AND p.name ILIKE ${contains(query)}`
		: Prisma.sql`AND pup."lastVisitedAt" IS NOT NULL`;
	return db.$queryRaw<
		{
			id: string;
			name: string;
			canReadRoadmap: boolean;
			projectTabConfig: Prisma.JsonValue;
			projectTabPrefs: Prisma.JsonValue;
		}[]
	>(Prisma.sql`
		SELECT p.id, p.name, p."projectTabConfig", pup."projectTabPrefs",
			CASE WHEN pm.id IS NOT NULL
				THEN pm.role::text = ANY(ARRAY[${PROJECT_ROLES}]::text[])
				ELSE om.role = ANY(ARRAY[${ORGANIZATION_ROLES}]::text[])
			END AS "canReadRoadmap"
		FROM project p
		${access.joins}
		LEFT JOIN project_user_preference pup ON pup."projectId" = p.id
			AND pup."userId" = ${input.userId}
		WHERE ${access.where}
			${nameMatch}
		ORDER BY pup."lastVisitedAt" DESC NULLS LAST, LOWER(p.name), p.id
		LIMIT ${input.limit}
	`);
}

interface RecentInput {
	organizationId: string;
	userId: string;
	projectIds: string[];
	storyIds: string[];
}

/**
 * Of the projects and work items a caller visited, return only those that
 * still exist and that the caller can still open.
 */
export async function findAccessibleRecent(input: RecentInput) {
	const projectAccess = accessibleProjects(
		input.organizationId,
		input.userId,
		PROJECT_READ_ROLES,
		ORGANIZATION_READ_ROLES,
	);
	const storyAccess = accessibleProjects(
		input.organizationId,
		input.userId,
		PROJECT_ROLES,
		ORGANIZATION_ROLES,
	);
	const roadmap = visibleRoadmap(input.userId);
	const [projects, stories] = await Promise.all([
		input.projectIds.length > 0
			? db.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
				SELECT p.id, p.name
				FROM project p
				${projectAccess.joins}
				WHERE ${projectAccess.where}
					AND p.id IN (${Prisma.join(input.projectIds)})
			`)
			: [],
		input.storyIds.length > 0
			? db.$queryRaw<SearchRow[]>(Prisma.sql`
				SELECT s.id, p.id AS "projectId", p.name AS "projectName", s.title, s.identifier
				FROM user_story s
				JOIN project p ON p.id = s."projectId"
				${storyAccess.joins}
				${roadmap.joins}
				WHERE ${storyAccess.where}
					AND ${roadmap.where}
					AND NOT (s.kind = 'INITIATIVE' AND p."initiativesEnabled" = false)
					AND s.id IN (${Prisma.join(input.storyIds)})
			`)
			: [],
	]);
	return { projects, stories };
}
