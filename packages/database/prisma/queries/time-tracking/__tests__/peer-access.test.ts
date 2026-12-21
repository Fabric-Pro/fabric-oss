import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { buildPeerTimePolicies } from "../../../../scripts/peer-time-policies";
import type { Prisma } from "../../../client";

const sql = new PGlite();
const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("../../audit-log", () => ({ recordAuditTx: audit }));
vi.mock("../../../client", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../../client")>();
	return {
		...actual,
		db: {
			$queryRaw: async (q: Prisma.Sql) =>
				(await sql.query(q.text, q.values)).rows,
			$transaction: <T>(fn: (tx: unknown) => Promise<T>) =>
				sql.transaction((pg) =>
					fn({
						$queryRaw: async (q: Prisma.Sql) =>
							(await pg.query(q.text, q.values)).rows,
					}),
				),
		},
	};
});

const {
	listPeerTimeAccess,
	listPeerTimeCandidates,
	mutatePeerTimeAccess,
	buildLiveTimeSharingGrantsSql,
} = await import("../peer-access");
const scope = { organizationId: "org-a", projectId: "project-a" };
const viewer = { type: "user", userId: "reader" } as const;
const owner = { type: "user", userId: "author" } as const;
const viewerScope = { ...scope, viewerId: viewer.userId };
function request() {
	return mutatePeerTimeAccess(
		{ ...scope, op: "request", ownerId: owner.userId },
		viewer,
	);
}
async function requestId() {
	const result = await request();
	if (!result) {
		throw Error("Expected a pending request");
	}
	return result.id;
}
function approve(id: string) {
	return mutatePeerTimeAccess({ ...scope, op: "approve", id }, owner);
}
async function grants() {
	const q = buildLiveTimeSharingGrantsSql(viewerScope);
	return (await sql.query(q.text, q.values)).rows;
}

describe("project time consent", () => {
	beforeAll(async () => {
		await sql.exec(`
			CREATE TABLE "user"(id text PRIMARY KEY,name text NOT NULL,banned boolean,"banExpires" timestamp);
			CREATE TABLE organization(id text PRIMARY KEY,"deletedAt" timestamp);
			CREATE TABLE member(id text PRIMARY KEY,"organizationId" text,"userId" text, UNIQUE ("organizationId","userId"));
			CREATE TABLE project(id text PRIMARY KEY,"organizationId" text,"deletedAt" timestamp);
			CREATE TABLE project_member(id text PRIMARY KEY,"projectId" text,"userId" text,role text,"acceptedAt" timestamp,"expiresAt" timestamp,
				UNIQUE ("projectId","userId"));
		`);
		await sql.exec(
			readFileSync(
				new URL(
					"../../../migrations/20261218190000_peer_time_access/migration.sql",
					import.meta.url,
				),
				"utf8",
			),
		);
		for (const policy of buildPeerTimePolicies()) {
			await sql.exec(policy.sql);
		}
		await sql.exec(
			"CREATE ROLE peer_test; GRANT SELECT ON ALL TABLES IN SCHEMA public TO peer_test; GRANT INSERT,UPDATE,DELETE ON time_tracking_peer_access TO peer_test;",
		);
	}, 30000);
	beforeEach(async () => {
		audit.mockReset();
		await sql.exec(`
		TRUNCATE time_tracking_peer_access,project_member,project,member,organization,"user";
		INSERT INTO organization(id) VALUES ('org-a'),('org-b');
		INSERT INTO project(id,"organizationId") VALUES ('project-a','org-a'),('project-b','org-a');
		INSERT INTO "user"(id,name) VALUES ('reader','Lee'),('author','Sam'),('third','Cam'),('guest','Jess');
		INSERT INTO member(id,"organizationId","userId") SELECT id,'org-a',id FROM "user" WHERE id<>'guest';
		INSERT INTO project_member(id,"projectId","userId",role,"acceptedAt") SELECT id,'project-a',id,'EDITOR',now() FROM "user";
		`);
	});
	afterAll(() => sql.close());
	it("returns only the eligible roster, including literal rather than wildcard searches", async () => {
		const page = await listPeerTimeCandidates(scope, viewer.userId);
		expect(page.people).toEqual([
			{ id: "author", name: "Sam" },
			{ id: "third", name: "Cam" },
		]);
		for (const input of [
			{ ...scope, organizationId: "org-b" },
			{ ...scope, projectId: "project-b" },
			{ ...scope, search: "%" },
		]) {
			expect(
				(await listPeerTimeCandidates(input, viewer.userId)).people,
			).toEqual([]);
		}
		expect((await listPeerTimeCandidates(scope, "guest")).people).toEqual(
			[],
		);
		expect(
			(
				await listPeerTimeCandidates(
					{ ...scope, search: "SAM" },
					viewer.userId,
				)
			).people,
		).toEqual([{ id: "author", name: "Sam" }]);
	});
	it("does not grant on request; only the owner approves, export is separate", async () => {
		const id = await requestId();
		expect(await request()).toBeNull();
		expect(await grants()).toEqual([]);
		expect((await listPeerTimeAccess(scope, "third")).requests).toEqual([]);
		const pending = await listPeerTimeAccess(scope, owner.userId);
		expect(pending.requests).toHaveLength(1);
		expect(pending.requests[0]).toMatchObject({
			id,
			ownerName: "Sam",
			viewerName: "Lee",
			status: "pending",
			allowExport: false,
		});
		for (const actor of [
			viewer,
			{ ...owner, userId: "third" },
			{ ...owner, impersonatedById: "third" },
			{ ...owner, type: "agent" as const },
		]) {
			expect(
				await mutatePeerTimeAccess(
					{ ...scope, op: "approve", id },
					actor,
				),
			).toBeNull();
		}
		expect(await approve(id)).toEqual({ id });
		expect(await approve(id)).toBeNull();
		expect(await grants()).toEqual([
			expect.objectContaining({
				projectId: "project-a",
				subjectUserId: "author",
				canExport: false,
			}),
		]);
		expect(
			await mutatePeerTimeAccess({ ...scope, op: "revoke", id }, owner),
		).toEqual({ id });
		expect(await grants()).toEqual([]);
		expect(audit.mock.calls.map(([, row]) => row.action)).toEqual([
			"time.access_requested",
			"time.access_approved",
			"time.access_revoked",
		]);
	});
	it("accepts an explicitly earlier work date and explicit CSV or lets either party cancel", async () => {
		const old = await requestId();
		expect(
			await mutatePeerTimeAccess(
				{ ...scope, op: "deny", id: old },
				owner,
			),
		).toEqual({ id: old });
		const id = await requestId();
		expect(
			await mutatePeerTimeAccess(
				{
					...scope,
					op: "approve",
					id,
					allowExport: true,
					fromDate: "2025-03-12",
				},
				owner,
			),
		).toEqual({ id });
		expect(
			(await listPeerTimeAccess(scope, viewer.userId)).requests,
		).toMatchObject([{ allowExport: true, fromDate: "2025-03-12" }]);
		expect(
			await mutatePeerTimeAccess({ ...scope, op: "revoke", id }, viewer),
		).toEqual({ id });
	});
	it.each([
		[
			"an expired project membership is extended",
			"UPDATE project_member SET \"expiresAt\"=now()-interval '1 day' WHERE id='reader'; UPDATE project_member SET \"expiresAt\"=NULL WHERE id='reader'",
		],
		[
			"the owner rejoins the project",
			"DELETE FROM project_member WHERE id='author'; INSERT INTO project_member(id,\"projectId\",\"userId\",role,\"acceptedAt\") VALUES ('a2','project-a','author','EDITOR',now())",
		],
		[
			"the viewer rejoins the organization",
			"DELETE FROM member WHERE id='reader'; INSERT INTO member VALUES ('r2','org-a','reader')",
		],
		[
			"a project is restored",
			"UPDATE project SET \"deletedAt\"=now() WHERE id='project-a'; UPDATE project SET \"deletedAt\"=NULL WHERE id='project-a'",
		],
		[
			"an organization is restored",
			"UPDATE organization SET \"deletedAt\"=now() WHERE id='org-a'; UPDATE organization SET \"deletedAt\"=NULL WHERE id='org-a'",
		],
	])("does not revive consent when %s", async (_, change) => {
		const old = await requestId();
		await approve(old);
		await sql.exec(change);
		expect(await grants()).toEqual([]);
		expect(
			(await listPeerTimeAccess(scope, viewer.userId)).requests,
		).toEqual([]);
		const fresh = await requestId();
		expect(fresh).not.toBe(old);
		expect(await approve(old)).toBeNull();
		expect(await grants()).toEqual([]);
	});
	it.each([
		["pending", viewer, owner],
		["pending", owner, viewer],
		["approved", viewer, owner],
		["approved", owner, viewer],
	] as const)(
		"lets the active participant end %s consent during a counterpart's suspension (%o)",
		async (state, active, unavailable) => {
			const id = await requestId();
			if (state === "approved") {
				await mutatePeerTimeAccess(
					{ ...scope, op: "approve", id, allowExport: true },
					owner,
				);
			}
			await sql.query('UPDATE "user" SET banned=true WHERE id=$1', [
				unavailable.userId,
			]);
			expect(await grants()).toEqual([]);
			await sql.exec("SET ROLE peer_test");
			try {
				const list = (actorId: string) =>
					listPeerTimeAccess(scope, actorId);
				expect((await list(active.userId)).requests).toMatchObject([
					{
						id,
						status: "inactive",
						allowExport: false,
						fromDate: null,
					},
				]);
				expect((await list(unavailable.userId)).requests).toEqual([]);
				expect((await list("third")).requests).toEqual([]);
				expect(await approve(id)).toBeNull();
				expect(
					await mutatePeerTimeAccess(
						{ ...scope, op: "revoke", id },
						active,
					),
				).toEqual({ id });
			} finally {
				await sql.exec("RESET ROLE");
			}
			await sql.query('UPDATE "user" SET banned=false WHERE id=$1', [
				unavailable.userId,
			]);
			expect(
				(await listPeerTimeAccess(scope, viewer.userId)).requests,
			).toEqual([]);
			expect(await grants()).toEqual([]);
		},
	);
	it("requires a new request and approval when a reader rejoins with a pending request", async () => {
		const old = await requestId();
		await sql.exec(`DELETE FROM member WHERE id='reader';
			INSERT INTO member VALUES ('returning-reader','org-a','reader')`);
		expect(
			(await listPeerTimeAccess(scope, owner.userId)).requests,
		).toEqual([]);
		expect(await approve(old)).toBeNull();
		const fresh = await requestId();
		expect(fresh).not.toBe(old);
		expect(await grants()).toEqual([]);
		expect(await approve(fresh)).toEqual({ id: fresh });
		expect(await grants()).toHaveLength(1);
	});
	it("rejects self, guests and a different tenant; rolls back if the audit is unavailable", async () => {
		for (const ownerId of [viewer.userId, "guest", "absent"]) {
			expect(
				await mutatePeerTimeAccess(
					{ ...scope, op: "request", ownerId },
					viewer,
				),
			).toBeNull();
		}
		expect(
			await mutatePeerTimeAccess(
				{
					...scope,
					organizationId: "org-b",
					op: "request",
					ownerId: owner.userId,
				},
				viewer,
			),
		).toBeNull();
		audit.mockRejectedValueOnce(Error("Audit unavailable"));
		await expect(request()).rejects.toThrow("Audit unavailable");
		expect(
			(await listPeerTimeAccess(scope, viewer.userId)).requests,
		).toEqual([]);
	});
	it("enforces participant and decision boundaries on a restricted database role", async () => {
		await sql.exec(
			"SET ROLE peer_test; SET app.tenant_type='organization'; SET app.tenant_id='org-a'; SET app.user_id='reader';",
		);
		try {
			const id = await requestId();
			expect(
				(
					await sql.query(
						"UPDATE time_tracking_peer_access SET status='approved', \"fromDate\"=current_date RETURNING id",
					)
				).rows,
			).toEqual([]);
			await sql.exec("SET app.user_id='third'");
			expect(
				(await sql.query("SELECT * FROM time_tracking_peer_access"))
					.rows,
			).toEqual([]);
			await sql.exec("SET app.user_id='author'");
			expect(await approve(id)).toEqual({ id });
			await sql.exec("SET app.user_id='reader'");
			expect(await grants()).toHaveLength(1);
			await sql.exec("SET app.tenant_id='org-b'");
			expect(await grants()).toHaveLength(0);
			await sql.exec("SET app.tenant_id='org-a'");
			expect(
				await mutatePeerTimeAccess(
					{ ...scope, op: "revoke", id },
					viewer,
				),
			).toEqual({ id });
			expect(await grants()).toHaveLength(0);
		} finally {
			await sql.exec(
				"RESET ROLE; RESET app.user_id; RESET app.tenant_id; RESET app.tenant_type;",
			);
		}
	});
});
