import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { hasReachableDatabaseUrl } from "../../../../__tests__/_helpers/db-availability";
import { db } from "../../../client";
import {
	type AccessibleTimeReportFilters,
	loadAccessibleTimeReportRows,
} from "../accessible-report";

// Exercise the actual SQL cutoff, including the last admitted entry, with a small fixture.
vi.mock("../time-report", async (importOriginal) => ({
	...(await importOriginal<typeof import("../time-report")>()),
	MAX_TIME_REPORT_ROWS: 10,
}));

describe.skipIf(!hasReachableDatabaseUrl())(
	"accessible time rows in PostgreSQL",
	() => {
		it("correlates each consent with its project, author, dates, current memberships and export right", async () => {
			const prefix = `report-test-${randomUUID()}-`;
			const id = (name: string) => prefix + name;
			const rollback = new Error("Roll back fixtures");
			const org = id("org");
			const foreign = id("elsewhere");
			const viewer = id("reader");
			const a = id("project-a");
			const b = id("project-b");
			const c = id("project-c");
			const d = id("foreign-project");
			const x = id("x");
			const y = id("y");
			await expect(
				db.$transaction(
					async (tx) => {
						for (const user of [viewer, x, y]) {
							await tx.$executeRaw`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt")
					VALUES (${user},${user},${`${user}@example.com`},true,now(),now())`;
						}
						for (const team of [org, foreign]) {
							await tx.$executeRaw`INSERT INTO organization (id,name,slug,"createdAt") VALUES (${team},${team},${team},now())`;
							for (const user of [viewer, x, y]) {
								await tx.$executeRaw`INSERT INTO member (id,"organizationId","userId",role,"createdAt")
					VALUES (${team + user},${team},${user},'member',now())`;
							}
						}
						for (const [project, tenant] of [
							[a, org],
							[b, org],
							[c, org],
							[d, foreign],
						] as const) {
							await tx.$executeRaw`INSERT INTO project (id,name,"userId","organizationId","updatedAt")
					VALUES (${project},${project},${x},${tenant},now())`;
							for (const user of [viewer, x, y]) {
								if (project === c && user === viewer) {
									continue;
								}
								await tx.$executeRaw`INSERT INTO project_member (id,"projectId","userId",role,"invitedBy","acceptedAt")
					VALUES (${project + user},${project},${user},'VIEWER',${x},now())`;
							}
							for (const user of [viewer, x, y]) {
								for (const day of [
									"2026-01-01",
									"2026-01-02",
								]) {
									await tx.$executeRaw`INSERT INTO time_entry (id,"organizationId","projectId","userId","workDate",timezone,
							"durationMinutes",activity,billable,"startStopRequired","updatedAt",description)
							VALUES (${project + user + day},${tenant},${project},${user},${day}::date,'UTC',30,'DEVELOPMENT',true,false,now(),'Private note')`;
								}
							}
						}
						for (const [project, owner, allowExport] of [
							[a, x, false],
							[b, y, true],
						] as const) {
							await tx.$executeRaw`INSERT INTO time_tracking_peer_access (id,"organizationId","projectId","ownerMemberId","viewerMemberId","ownerOrgMemberId","viewerOrgMemberId","orgEpoch","projectEpoch","ownerEpoch","viewerEpoch",status,"fromDate","allowExport")
					VALUES (${project},${org},${project},${project + owner},${project + viewer},${org + owner},${org + viewer},0,0,0,0,'approved','2026-01-02',${allowExport})`;
						}
						const base = {
							organizationId: org,
							scope: "all-accessible",
							from: "2026-01-01",
							to: "2026-01-31",
						} as const;
						// Create a transaction-local test role. The rollback below removes both the role and the fixtures.
						await tx.$executeRaw`CREATE ROLE example_time_report_reader NOLOGIN NOSUPERUSER NOBYPASSRLS`;
						await tx.$executeRaw`GRANT USAGE ON SCHEMA public TO example_time_report_reader`;
						await tx.$executeRaw`GRANT SELECT ON time_entry, project, organization, member, "user", project_member, time_tracking_peer_access TO example_time_report_reader`;
						const readAsViewer = async (
							input: AccessibleTimeReportFilters = base,
						) => {
							await tx.$executeRaw`SET LOCAL ROLE example_time_report_reader`;
							const policy = await tx.$queryRaw<
								{ active: boolean }[]
							>`SELECT row_security_active('time_entry') AND row_security_active('time_tracking_peer_access') AS active`;
							expect(policy[0]?.active).toBe(true);
							// No ambient identity: the production report must establish its own transaction-local context.
							await tx.$queryRaw`SELECT set_config('app.tenant_type','none',true),set_config('app.tenant_id','',true),set_config('app.user_id','',true)`;
							const result = await loadAccessibleTimeReportRows(
								input,
								viewer,
								tx,
							);
							await tx.$executeRaw`RESET ROLE`;
							return result;
						};
						const run = async (
							input: AccessibleTimeReportFilters = base,
						) => {
							const result = await readAsViewer(input);
							if (result.status !== "ok") {
								throw new Error("Unexpected row cap");
							}
							return result.rows;
						};
						const rows = await run();
						expect(rows).toHaveLength(6);
						expect(
							rows.filter((r) => r.userId === viewer),
						).toHaveLength(4);
						expect(
							rows
								.filter((r) => r.userId !== viewer)
								.map((r) => [
									r.projectId,
									r.userId,
									r.workDate,
									r.canExport,
									r.description,
								]),
						).toEqual([
							[a, x, "2026-01-02", false, null],
							[b, y, "2026-01-02", true, null],
						]);
						expect(
							await run({
								...base,
								scope: "project",
								projectId: a,
								userIds: [y],
							}),
						).toEqual([]);
						expect(
							await run({
								...base,
								scope: "project",
								projectId: d,
							}),
						).toEqual([]);
						await tx.$executeRaw`UPDATE project_member SET role='PROJECT_ADMIN' WHERE id=${a + viewer}`;
						const managed = await run({
							...base,
							scope: "project",
							projectId: a,
						});
						expect(managed).toHaveLength(6);
						expect(new Set(managed.map((r) => r.id)).size).toBe(6);
						expect(
							managed.every(
								(r) =>
									r.canExport &&
									r.description === "Private note",
							),
						).toBe(true);
						await tx.$executeRaw`UPDATE member SET role='admin' WHERE id=${org + viewer}`;
						expect(
							await run({
								...base,
								scope: "project",
								projectId: c,
							}),
						).toEqual([]);
						expect(
							(await run()).some((r) => r.projectId === c),
						).toBe(false);
						await tx.$executeRaw`UPDATE project_member SET "expiresAt"='2000-01-01' WHERE id=${b + viewer}`;
						expect(
							await run({
								...base,
								scope: "project",
								projectId: b,
							}),
						).toEqual([]);
						await tx.$executeRaw`UPDATE project_member SET "expiresAt"=NULL WHERE id=${b + viewer}`;
						expect(
							(
								await run({
									...base,
									scope: "project",
									projectId: b,
								})
							).every((r) => r.userId === viewer),
						).toBe(true);
						const capDay = {
							...base,
							from: "2040-01-01",
							to: "2040-01-01",
						};
						await tx.$executeRaw`
							INSERT INTO time_entry (id, "organizationId", "projectId", "userId", "workDate",
								timezone, "durationMinutes", activity, billable, "startStopRequired", "updatedAt")
							SELECT ${id("boundary")} || n, ${org}, ${a}, ${viewer}, DATE '2040-01-01',
								'UTC', 1, 'DEVELOPMENT', n <= 10, false, now()
							FROM generate_series(1,11) n`;
						expect(
							await run({ ...capDay, billable: true }),
						).toHaveLength(10);
						expect(
							await run({ ...capDay, billable: false }),
						).toHaveLength(1);
						expect(await readAsViewer(capDay)).toEqual({
							status: "too_many_rows",
							limit: 10,
						});

						await tx.$executeRaw`UPDATE "user" SET banned=true WHERE id=${viewer}`;
						expect(await run()).toEqual([]);
						await tx.$executeRaw`UPDATE "user" SET banned=false WHERE id=${viewer}`;
						await tx.$executeRaw`DELETE FROM member WHERE id=${org + viewer}`;
						expect(await run()).toEqual([]);
						throw rollback;
					},
					{ timeout: 20000 },
				),
			).rejects.toBe(rollback);
		}, 30000);
	},
);
