import { randomUUID } from "node:crypto";
import { Prisma } from "../../client";
import { withTimeTrackingActor } from "./peer-access";

type Caller = { organizationId: string; userId: string };

export type SavedTimeQueryRow = {
	id: string;
	name: string;
	projectId: string | null;
	shared: boolean;
	filters: unknown;
	isFavorite: boolean;
	isMine: boolean;
};

// Explicit predicates are required even on database roles that bypass RLS.
function member(c: Caller) {
	return Prisma.sql`EXISTS (SELECT 1 FROM "member" m JOIN organization o ON o.id = m."organizationId" AND o."deletedAt" IS NULL JOIN "user" u ON u.id = m."userId" AND (u.banned IS NOT TRUE OR u."banExpires" <= timezone('UTC', statement_timestamp())) WHERE m."organizationId" = ${c.organizationId} AND m."userId" = ${c.userId})`;
}

function liveProject(c: Caller, project: Prisma.Sql) {
	return Prisma.sql`EXISTS (
		SELECT 1 FROM project p WHERE p.id = ${project}
			AND p."organizationId" = ${c.organizationId} AND p."deletedAt" IS NULL
			AND (p."userId" = ${c.userId} OR EXISTS (
				SELECT 1 FROM project_member pm WHERE pm."projectId" = p.id AND pm."userId" = ${c.userId}
				  AND pm."acceptedAt" IS NOT NULL AND (pm."expiresAt" IS NULL OR pm."expiresAt" > timezone('UTC', statement_timestamp()))
			))
	)`;
}

function visible(c: Caller) {
	return Prisma.sql`q."organizationId" = ${c.organizationId} AND ${member(c)}
		AND (q."projectId" IS NULL OR ${liveProject(c, Prisma.sql`q."projectId"`)})
		AND (q."userId" = ${c.userId} OR (q.shared AND q."projectId" IS NOT NULL))`;
}

export function listSavedTimeQueries(
	c: Caller,
	projectId?: string,
	cursor?: string,
) {
	const location = projectId
		? Prisma.sql`${liveProject(c, Prisma.sql`${projectId}`)} AND (q."projectId" = ${projectId} OR q."projectId" IS NULL)`
		: Prisma.sql`q."userId" = ${c.userId}`;
	return withTimeTrackingActor(c, c.userId, (tx) =>
		tx.$queryRaw<SavedTimeQueryRow[]>(Prisma.sql`
			SELECT q.id, q.name, q."projectId", q.shared, q.filters, q."userId" = ${c.userId} AS "isMine",
				EXISTS (SELECT 1 FROM time_query_favorite f WHERE f."queryId" = q.id AND f."organizationId" = q."organizationId"
					AND f."userId" = ${c.userId}) AS "isFavorite"
			FROM time_query_definition q WHERE ${visible(c)} AND ${location} ${cursor ? Prisma.sql`AND q.id > ${cursor}` : Prisma.empty}
			ORDER BY q.id LIMIT 201
		`),
	);
}

export async function insertSavedTimeQuery(
	c: Caller,
	data: {
		name: string;
		projectId?: string;
		shared: boolean;
		filters: Record<string, unknown>;
	},
) {
	const id = randomUUID();
	const project = data.projectId
		? liveProject(c, Prisma.sql`${data.projectId}`)
		: Prisma.sql`true`;
	// The empty string cannot be a project ID; JSON tuple encoding also avoids separator collisions.
	const key = JSON.stringify([data.projectId ?? "", data.name.toLowerCase()]);
	return withTimeTrackingActor(c, c.userId, async (tx) => {
		const created = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
			INSERT INTO time_query_definition (id,"organizationId","userId","projectId",name,"nameKey",shared,filters)
			SELECT ${id}, ${c.organizationId}, ${c.userId}, ${data.projectId ?? null}, ${data.name},
				${key}, ${data.shared}, ${JSON.stringify(data.filters)}::jsonb
			WHERE ${member(c)} AND ${project}
			ON CONFLICT ("organizationId", "userId", "nameKey") DO NOTHING
			RETURNING id
		`);
		if (created[0]) {
			return { status: "created", id: created[0].id } as const;
		}
		const matches = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
			SELECT q.id FROM time_query_definition q
			WHERE ${visible(c)} AND q."userId" = ${c.userId} AND q."nameKey" = ${key} LIMIT 1
		`);
		return { status: matches.length ? "duplicate" : "not_found" } as const;
	});
}

export async function deleteSavedTimeQuery(c: Caller, id: string) {
	const result = await withTimeTrackingActor(c, c.userId, (tx) =>
		tx.$queryRaw<{ id: string }[]>(Prisma.sql`
			DELETE FROM time_query_definition q
			WHERE q.id = ${id} AND q."userId" = ${c.userId} AND ${visible(c)} RETURNING q.id
		`),
	);
	return result[0] ?? null;
}

export async function setSavedTimeQueryFavorite(
	c: Caller,
	id: string,
	favorite: boolean,
) {
	// Select and mutate against the same authorized snapshot. Repeating the request is a no-op.
	const operation = favorite
		? Prisma.sql`INSERT INTO time_query_favorite ("organizationId", "queryId", "userId")
			SELECT ${c.organizationId}, id, ${c.userId} FROM target ON CONFLICT DO NOTHING`
		: Prisma.sql`DELETE FROM time_query_favorite WHERE "organizationId" = ${c.organizationId}
			AND "userId" = ${c.userId} AND "queryId" IN (SELECT id FROM target)`;
	const rows = await withTimeTrackingActor(c, c.userId, (tx) =>
		tx.$queryRaw<{ id: string }[]>(Prisma.sql`
			WITH target AS (
				SELECT q.id FROM time_query_definition q WHERE q.id = ${id} AND ${visible(c)}
			), changed AS (${operation}) SELECT id FROM target
		`),
	);
	return rows[0] ?? null;
}
