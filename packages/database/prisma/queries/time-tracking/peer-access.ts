import { randomUUID } from "node:crypto";
import {
	hasPermission,
	Permissions,
	PROJECT_ROLE_PERMISSIONS,
} from "@repo/permissions";
import { db, Prisma } from "../../client";
import { type AuditActor, recordAuditTx } from "../audit-log";

type ProjectScope = { organizationId: string; projectId: string };
export type PeerTimeAccessChange = ProjectScope &
	(
		| { op: "request"; ownerId: string }
		| {
				op: "approve";
				id: string;
				allowExport?: boolean;
				fromDate?: string;
		  }
		| { op: "deny" | "revoke"; id: string }
	);

// Compose SQL at query execution rather than when importing the database module.
const orgPair = () => Prisma.sql`
	JOIN organization org ON org.id = p."organizationId" AND org."deletedAt" IS NULL
	JOIN member om ON om."organizationId" = org.id AND om."userId" = o."userId"
	JOIN member vm ON vm."organizationId" = org.id AND vm."userId" = v."userId"
`;
function memberships() {
	// Use the same role map as the project's roster gate; unknown roles fail closed.
	const rosterRoles = Object.entries(PROJECT_ROLE_PERMISSIONS)
		.filter(([, permissions]) =>
			hasPermission(permissions, Permissions.PROJECT_MEMBERS_READ),
		)
		.map(([role]) => role);
	return Prisma.sql`
	p."deletedAt" IS NULL AND ${rosterRoles.length ? Prisma.sql`v.role::text IN (${Prisma.join(rosterRoles)})` : Prisma.sql`FALSE`}
	AND o."acceptedAt" IS NOT NULL AND v."acceptedAt" IS NOT NULL
	AND (o."expiresAt" IS NULL OR o."expiresAt" > timezone('UTC', statement_timestamp()))
	AND (v."expiresAt" IS NULL OR v."expiresAt" > timezone('UTC', statement_timestamp()))
	`;
}
const activeOwner = () =>
	Prisma.sql`(ou.banned IS NOT TRUE OR ou."banExpires" <= timezone('UTC', statement_timestamp()))`;
const activeViewer = () =>
	Prisma.sql`(vu.banned IS NOT TRUE OR vu."banExpires" <= timezone('UTC', statement_timestamp()))`;
const activeAccounts = () =>
	Prisma.sql`(${activeOwner()} AND ${activeViewer()})`;
const activePair = () => Prisma.sql`${memberships()} AND ${activeAccounts()}`;
const consentMemberships = () => Prisma.sql`
	FROM time_tracking_peer_access g
	JOIN project p ON p.id = g."projectId" AND p."organizationId" = g."organizationId"
		AND p."timeSharingEpoch" = g."projectEpoch"
	JOIN project_member o ON o.id = g."ownerMemberId" AND o."projectId" = p.id
		AND o."timeSharingEpoch" = g."ownerEpoch"
	JOIN project_member v ON v.id = g."viewerMemberId" AND v."projectId" = p.id
		AND v."timeSharingEpoch" = g."viewerEpoch"
	JOIN "user" ou ON ou.id = o."userId"
	JOIN "user" vu ON vu.id = v."userId"
	${orgPair()}
	WHERE om.id = g."ownerOrgMemberId" AND vm.id = g."viewerOrgMemberId"
	AND org."timeSharingEpoch" = g."orgEpoch" AND ${memberships()}
`;
const liveGrants = () =>
	Prisma.sql`${consentMemberships()} AND ${activeAccounts()}`;

// Suspending a counterpart prevents all time reads, decisions and CSV downloads.
// An active participant can still end their own existing consent.
function manageableConsents(actorId: string) {
	return Prisma.sql`${consentMemberships()}
		AND ((ou.id = ${actorId} AND ${activeOwner()}) OR (vu.id = ${actorId} AND ${activeViewer()}))`;
}

/** A relation, not independently reusable project and person lists. fromWorkDate is a SQL DATE. */
export function buildLiveTimeSharingGrantsSql(input: {
	organizationId: string;
	viewerId: string;
	projectId?: string;
}): Prisma.Sql {
	return Prisma.sql`
		SELECT p.id AS "projectId", ou.id AS "subjectUserId", g."allowExport" AS "canExport",
		       g."fromDate" AS "fromWorkDate"
		${liveGrants()} AND p."organizationId" = ${input.organizationId}
		AND vu.id = ${input.viewerId} AND g.status = 'approved'
		${input.projectId === undefined ? Prisma.empty : Prisma.sql`AND p.id = ${input.projectId}`}
	`;
}

// The Portal and OAuth entry points use the same explicitly authenticated actor.
// Keep the policy variables local to this transaction, not the pooled connection.
export function withTimeTrackingActor<T>(
	scope: Pick<ProjectScope, "organizationId">,
	actorId: string,
	fn: (tx: Prisma.TransactionClient) => Promise<T>,
	existing?: Prisma.TransactionClient,
	isolationLevel?: Prisma.TransactionIsolationLevel,
): Promise<T> {
	const run = async (tx: Prisma.TransactionClient) => {
		await tx.$queryRaw(Prisma.sql`SELECT
			set_config('app.tenant_type', 'organization', true),
			set_config('app.tenant_id', ${scope.organizationId}, true),
			set_config('app.user_id', ${actorId}, true)
		`);
		return fn(tx);
	};
	return existing ? run(existing) : db.$transaction(run, { isolationLevel });
}
/** Names for the consent picker, only within the current viewer's accepted project roster. */
export async function listPeerTimeCandidates(
	input: ProjectScope & { search?: string; cursor?: string },
	actorId: string,
) {
	const people = await withTimeTrackingActor(input, actorId, (tx) =>
		tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
			SELECT ou.id, ou.name FROM project p
			JOIN project_member v ON v."projectId" = p.id AND v."userId" = ${actorId}
			JOIN project_member o ON o."projectId" = p.id AND o."userId" <> v."userId"
			JOIN "user" ou ON ou.id = o."userId" JOIN "user" vu ON vu.id = v."userId"
			${orgPair()}
			WHERE p."organizationId" = ${input.organizationId} AND p.id = ${input.projectId} AND ${activePair()}
			${input.search ? Prisma.sql`AND strpos(lower(ou.name),lower(${input.search})) > 0` : Prisma.empty}
			${input.cursor ? Prisma.sql`AND ou.id > ${input.cursor}` : Prisma.empty}
			ORDER BY ou.id LIMIT 51
		`),
	);
	return {
		people: people.slice(0, 50),
		nextCursor: people.length > 50 ? (people[49]?.id ?? null) : null,
	};
}

export async function listPeerTimeAccess(
	input: ProjectScope & { cursor?: string },
	actorId: string,
) {
	const accounts = activeAccounts();
	const rows = await withTimeTrackingActor(input, actorId, (tx) =>
		tx.$queryRaw<
			{
				id: string;
				ownerId: string;
				viewerId: string;
				ownerName: string;
				viewerName: string;
				status: "pending" | "approved" | "inactive";
				fromDate: string | null;
				allowExport: boolean;
			}[]
		>(Prisma.sql`
		SELECT g.id, ou.id AS "ownerId", vu.id AS "viewerId", ou.name AS "ownerName",
		       vu.name AS "viewerName", CASE WHEN ${accounts} THEN g.status ELSE 'inactive' END AS status,
		       CASE WHEN ${accounts} THEN to_char(g."fromDate", 'YYYY-MM-DD') END AS "fromDate",
		       CASE WHEN ${accounts} THEN g."allowExport" ELSE false END AS "allowExport"
		${manageableConsents(actorId)} AND p."organizationId" = ${input.organizationId} AND p.id = ${input.projectId}
		${input.cursor ? Prisma.sql`AND g.id > ${input.cursor}` : Prisma.empty}
		ORDER BY g.id LIMIT 101
	`),
	);
	return {
		requests: rows.slice(0, 100),
		nextCursor: rows.length > 100 ? (rows[99]?.id ?? null) : null,
		actorId,
	};
}

/** A single conditional write checks membership, scope and actor; stale consent cannot be resurrected. */
export async function mutatePeerTimeAccess(
	input: PeerTimeAccessChange,
	actor: AuditActor & { userId: string },
) {
	if (
		!actor.userId ||
		actor.impersonatedById ||
		(actor.type !== "user" &&
			!(
				actor.type === "agent" &&
				(input.op === "request" || input.op === "revoke")
			))
	) {
		return null;
	}
	return withTimeTrackingActor(input, actor.userId, async (tx) => {
		let statement: Prisma.Sql;
		if (input.op === "request") {
			if (actor.userId === input.ownerId) {
				return null;
			}
			statement = Prisma.sql`
				INSERT INTO time_tracking_peer_access (
					id, "organizationId", "projectId", "ownerMemberId", "viewerMemberId",
					"ownerEpoch", "viewerEpoch", "projectEpoch",
					"ownerOrgMemberId", "viewerOrgMemberId", "orgEpoch"
				)
				SELECT ${randomUUID()}, p."organizationId", p.id, o.id, v.id,
				       o."timeSharingEpoch", v."timeSharingEpoch", p."timeSharingEpoch",
				       om.id, vm.id, org."timeSharingEpoch"
				FROM project p
				JOIN project_member o ON o."projectId" = p.id AND o."userId" = ${input.ownerId}
				JOIN project_member v ON v."projectId" = p.id AND v."userId" = ${actor.userId}
				JOIN "user" ou ON ou.id = o."userId" JOIN "user" vu ON vu.id = v."userId"
				${orgPair()}
				WHERE p.id = ${input.projectId} AND p."organizationId" = ${input.organizationId} AND ${activePair()}
				ON CONFLICT ON CONSTRAINT peer_time_access_pair_key DO NOTHING
				RETURNING id`;
		} else {
			const allowed = Prisma.sql`
				SELECT g.id ${input.op === "revoke" ? manageableConsents(actor.userId) : Prisma.sql`${liveGrants()} AND ou.id = ${actor.userId}`}
				AND p."organizationId" = ${input.organizationId} AND p.id = ${input.projectId} AND g.id = ${input.id}
			`;
			// Check status on the mutation target, not only a subquery's snapshot:
			// PostgreSQL then rechecks it after a competing approver releases the row.
			statement =
				input.op === "approve"
					? Prisma.sql`
				UPDATE time_tracking_peer_access SET status = 'approved',
				"allowExport" = ${input.allowExport ?? false},
				"fromDate" = COALESCE(${input.fromDate ?? null}::date, timezone('UTC',statement_timestamp())::date)
				WHERE id IN (${allowed}) AND status = 'pending' RETURNING id, to_char("fromDate", 'YYYY-MM-DD') AS "fromDate"
			`
					: Prisma.sql`
				DELETE FROM time_tracking_peer_access WHERE id IN (${allowed})
				${input.op === "deny" ? Prisma.sql`AND status = 'pending'` : Prisma.empty}
				RETURNING id
			`;
		}
		const [result] =
			await tx.$queryRaw<{ id: string; fromDate?: string }[]>(statement);
		if (!result) {
			return null;
		}
		const actions = {
			request: "time.access_requested",
			approve: "time.access_approved",
			deny: "time.access_denied",
			revoke: "time.access_revoked",
		} as const;
		await recordAuditTx(tx, {
			action: actions[input.op],
			category: "audit",
			actor,
			projectId: input.projectId,
			organizationId: input.organizationId,
			resource: { type: "time_access", id: result.id },
			metadata:
				input.op === "approve"
					? {
							allowExport: input.allowExport ?? false,
							fromDate: result.fromDate,
						}
					: undefined,
		});
		return { id: result.id };
	});
}
