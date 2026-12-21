import {
	ORG_ROLES,
	Permissions,
	PROJECT_ROLES,
	resolveOrgPermissions,
	resolveProjectPermissions,
} from "@repo/permissions";
import { DELETED_USER_NAME } from "@repo/utils/time-tracking";
import { Prisma } from "../../client";
import {
	buildLiveTimeSharingGrantsSql,
	withTimeTrackingActor,
} from "./peer-access";
import {
	MAX_TIME_REPORT_ROWS,
	type TimeReportFilters,
	type TimeReportRow,
} from "./time-report";

type Scope =
	| { scope: "project"; projectId: string }
	| { scope: "all-accessible"; projectId?: never };
export type AccessibleTimeReportFilters = Omit<
	TimeReportFilters,
	"projectIds"
> &
	Scope;
type QueryRow = TimeReportRow & { canExport: boolean };
type ReportRows = QueryRow[] | [{ id: null }];

// A non-nullable entry ID distinguishes an accepted result (including an empty one)
// from the single null row returned when the first max + 1 authorized rows are found.
function overflowed(rows: ReportRows): rows is [{ id: null }] {
	return rows[0]?.id === null;
}

// Join one row per entry, never one row per permission: a manager can also be the
// author or hold a peer grant. Evaluate current grants and roles in the same snapshot
// as the data, so a separately cached list of project/user IDs cannot grant access.
export async function loadAccessibleTimeReportRows(
	input: AccessibleTimeReportFilters,
	actorId: string,
	tx?: Prisma.TransactionClient,
) {
	const {
		organizationId,
		projectId,
		from,
		to,
		userIds,
		storyIds,
		billable,
		billingModel,
		activity,
	} = input;
	const orgReaders = ORG_ROLES.filter((role) =>
		resolveOrgPermissions(role).includes(Permissions.PROJECT_READ),
	);
	const projectReaders = PROJECT_ROLES.filter((role) =>
		resolveProjectPermissions(role).includes(Permissions.PROJECT_READ),
	);
	const orgReporters = ORG_ROLES.filter((role) =>
		resolveOrgPermissions(role).includes(Permissions.TIME_REPORT_VIEW),
	);
	const projectReporters = PROJECT_ROLES.filter((role) =>
		resolveProjectPermissions(role).includes(Permissions.TIME_REPORT_VIEW),
	);
	const peerGrants = buildLiveTimeSharingGrantsSql({
		organizationId,
		viewerId: actorId,
		projectId,
	});
	const filters = [
		Prisma.sql`e."workDate" BETWEEN ${from}::date AND ${to}::date`,
		...(input.scope === "project"
			? [Prisma.sql`p.id = ${input.projectId}`]
			: []),
		...(userIds
			? [Prisma.sql`e."userId" IN (${Prisma.join([...userIds])})`]
			: []),
		// A grant-only reader cannot use guesses about private work items as a filter oracle.
		...(storyIds
			? [
					Prisma.sql`r.manager AND e."storyId" IN (${Prisma.join([...storyIds])})`,
				]
			: []),
		...(billingModel
			? [Prisma.sql`p."billingModel"::text = ${billingModel}`]
			: []),
		...(activity ? [Prisma.sql`e.activity::text = ${activity}`] : []),
		...(billable !== undefined
			? [Prisma.sql`e.billable = ${billable}`]
			: []),
	];
	const rows = await withTimeTrackingActor(
		input,
		actorId,
		(client) =>
			client.$queryRaw<ReportRows>(Prisma.sql`
		WITH grants AS (${peerGrants}), bounded AS MATERIALIZED (
		SELECT e.id, e."workDate", e."createdAt",
			e."projectId", p.name AS "projectName", p."billingModel"::text AS "billingModel",
			e."userId", COALESCE(u.name, e."userNameSnapshot", ${DELETED_USER_NAME}) AS "userName",
			e.activity::text, e.billable, e."durationMinutes",
			CASE WHEN r.manager THEN e.timezone ELSE '' END AS timezone,
			CASE WHEN r.manager THEN e.description END AS description,
			CASE WHEN r.manager THEN e."storyId" END AS "storyId",
			CASE WHEN r.manager THEN e."storyIdentifier" END AS "storyIdentifier",
			CASE WHEN r.manager THEN e."storyTitle" END AS "storyTitle",
			CASE WHEN r.manager THEN e."startAt" END AS "startAt",
			CASE WHEN r.manager THEN e."stopAt" END AS "stopAt",
			(r.manager OR r.own OR COALESCE(g."canExport", false)) AS "canExport"
		FROM time_entry e
		JOIN project p ON p.id = e."projectId" AND p."organizationId" = e."organizationId" AND p."deletedAt" IS NULL
		JOIN organization o ON o.id = p."organizationId" AND o."deletedAt" IS NULL
		JOIN member m ON m."organizationId" = o.id AND m."userId" = ${actorId}
			AND m.role IN (${Prisma.join(orgReaders)})
		JOIN "user" actor ON actor.id = m."userId" AND (actor.banned IS NOT TRUE OR actor."banExpires" <= timezone('UTC', statement_timestamp()))
		LEFT JOIN "user" u ON u.id = e."userId"
		LEFT JOIN project_member pm ON pm."projectId" = p.id AND pm."userId" = m."userId"
			AND pm."acceptedAt" IS NOT NULL AND (pm."expiresAt" IS NULL OR pm."expiresAt" > timezone('UTC', statement_timestamp()))
		LEFT JOIN grants g ON g."projectId" = p.id AND g."subjectUserId" = e."userId" AND g."fromWorkDate" <= e."workDate"
		CROSS JOIN LATERAL (SELECT
			(CASE WHEN pm.id IS NOT NULL THEN pm.role::text IN (${Prisma.join(projectReporters)})
			    ELSE p."userId" = m."userId" AND m.role IN (${Prisma.join(orgReporters)}) END) AS manager,
			(e."userId" IS NOT DISTINCT FROM m."userId" AND
			 CASE WHEN pm.id IS NOT NULL THEN pm.role::text IN (${Prisma.join(projectReaders)})
			      ELSE p."userId" = m."userId" END) AS own
		) r
		WHERE e."organizationId" = ${organizationId} AND (r.manager OR r.own OR
			(pm.role::text IN (${Prisma.join(projectReaders)}) AND g."subjectUserId" IS NOT NULL))
			AND ${Prisma.join(filters, " AND ")}
		LIMIT ${MAX_TIME_REPORT_ROWS + 1}
		), bounds AS (SELECT COUNT(*) > ${MAX_TIME_REPORT_ROWS} AS overflow FROM bounded)
		SELECT b.id, to_char(b."workDate", 'YYYY-MM-DD') AS "workDate",
			b."projectId", b."projectName", b."billingModel", b."userId", b."userName",
			b.activity, b.billable, b."durationMinutes", b.timezone, b.description,
			b."storyId", b."storyIdentifier", b."storyTitle", b."startAt", b."stopAt", b."canExport"
		FROM bounds LEFT JOIN bounded b ON NOT bounds.overflow
		WHERE bounds.overflow OR b.id IS NOT NULL
		ORDER BY b."workDate", b."projectName", b."userName", b."createdAt", b.id
	`),
		tx,
	);
	return overflowed(rows)
		? { status: "too_many_rows" as const, limit: MAX_TIME_REPORT_ROWS }
		: { status: "ok" as const, rows };
}
