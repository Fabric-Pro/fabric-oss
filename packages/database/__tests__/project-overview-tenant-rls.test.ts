/**
 * Real-Postgres integration test for the Overview refresh tables (Fizzy #2188).
 *
 * Two halves:
 *  1. Row-level security, under the NOSUPERUSER/NOBYPASSRLS test role
 *     (`_helpers/rls-role.ts`): the four tables admit the project's
 *     organization and accepted project members (a guest whose session
 *     organization is another one included), nobody else, and refuse a row
 *     whose organizationId is not its project's. This proves the policy only;
 *     the writers that bypass row security take the organization from the
 *     locked project row and are tested with them.
 *  2. The hand-written constraints and the lifecycle, on the superuser
 *     connection the API and worker use: one RUNNING run per project, one
 *     PENDING recommendation per identity key and per target item, the
 *     composite target reference, and a permanent project delete.
 *
 * Within the project's organization the database admits every session of that
 * organization (the tenant branch of `project_member_or_tenant`); which
 * members of it may open a project is the application's `hasProjectAccess`.
 * "No tie" at this layer therefore means another organization, a member of
 * another project, an expired or pending invitation, or a personal session.
 *
 * Requires the `*_add_project_overview_refresh` migration and `apply:rls` on
 * the target database. Self-skips without a reachable DATABASE_URL.
 *
 * Run with:
 *   cross-env RUN_DB_INTEGRATION=1 dotenv -c -e ../../.env.local -- \
 *     vitest run __tests__/project-overview-tenant-rls.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, type Prisma } from "../prisma/client";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";
import {
	asRlsRole,
	ensureRlsTestRole,
	type TenantCtx,
} from "./_helpers/rls-role";

const RUN = `${Date.now()}-${process.pid}`;
const id = (name: string) => `overview-it-${name}-${RUN}`;

const USERS = {
	owner: id("owner"),
	colleague: id("colleague"),
	ownerB: id("owner-b"),
	guest: id("guest"),
	otherGuest: id("other-guest"),
	expired: id("expired"),
	pending: id("pending"),
};
const ORG_A = id("org-a");
const ORG_B = id("org-b");
const PA = id("project-a");
const PA2 = id("project-a2");
const PB = id("project-b");

const TABLES = [
	"project_overview_settings",
	"project_overview_item",
	"project_overview_refresh_run",
	"project_overview_recommendation",
] as const;

/** The error text Postgres raised, wherever the client put it. */
function errorText(error: unknown): string {
	if (!(error instanceof Error)) {
		return String(error);
	}
	const meta = (error as { meta?: unknown }).meta;
	const cause = (error as { cause?: unknown }).cause;
	return [
		error.message,
		JSON.stringify(meta ?? null),
		String(cause ?? ""),
	].join("\n");
}

async function rejection(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		return errorText(error);
	}
	throw new Error("expected the statement to be refused");
}

function item(
	projectId: string,
	organizationId: string,
	label: string,
	extra: Partial<Prisma.ProjectOverviewItemUncheckedCreateInput> = {},
) {
	return db.projectOverviewItem.create({
		data: {
			projectId,
			organizationId,
			section: "techStack",
			label,
			origin: "EXISTING_FIELD",
			position: 0,
			...extra,
		},
	});
}

function run(
	projectId: string,
	organizationId: string,
	status: "RUNNING" | "COMPLETED" | "FAILED",
) {
	return db.projectOverviewRefreshRun.create({
		data: {
			projectId,
			organizationId,
			trigger: "MANUAL",
			mode: "DO_BOTH",
			status,
			startedById: USERS.owner,
			leaseExpiresAt: new Date(Date.now() + 3_600_000),
		},
	});
}

function recommendation(
	projectId: string,
	organizationId: string,
	identityKey: string,
	extra: Partial<Prisma.ProjectOverviewRecommendationUncheckedCreateInput> = {},
) {
	return db.projectOverviewRecommendation.create({
		data: {
			projectId,
			organizationId,
			section: "techStack",
			kind: "FLAG_ITEM",
			identityKey,
			flagDetail: { flagType: "STALE", conflictSubject: "TEXT" },
			...extra,
		},
	});
}

describe.skipIf(!hasReachableDatabaseUrl())(
	"Overview refresh tables (real Postgres)",
	() => {
		beforeAll(async () => {
			for (const table of TABLES) {
				const present = await db.$queryRaw<{ name: string | null }[]>`
					SELECT to_regclass(${`public.${table}`})::text AS name`;
				if (!present[0]?.name) {
					throw new Error(
						`${table} is missing: apply the *_add_project_overview_refresh migration (prisma migrate deploy) and apply:rls to this database first`,
					);
				}
			}

			const now = new Date();
			for (const userId of Object.values(USERS)) {
				await db.user.create({
					data: {
						id: userId,
						name: userId,
						email: `${userId}@example.com`,
						emailVerified: true,
						createdAt: now,
						updatedAt: now,
					},
				});
			}
			for (const orgId of [ORG_A, ORG_B]) {
				await db.organization.create({
					data: {
						id: orgId,
						name: `Example ${orgId}`,
						slug: orgId,
						createdAt: now,
					},
				});
			}
			for (const [projectId, organizationId, userId] of [
				[PA, ORG_A, USERS.owner],
				[PA2, ORG_A, USERS.owner],
				[PB, ORG_B, USERS.ownerB],
			] as const) {
				await db.project.create({
					data: {
						id: projectId,
						name: `Example ${projectId}`,
						userId,
						organizationId,
						techStack: [],
						features: [],
						tags: [],
					},
				});
			}
			// A member of the project's organization who is not on the project.
			await db.member.create({
				data: {
					organizationId: ORG_A,
					userId: USERS.colleague,
					role: "member",
					createdAt: now,
				},
			});
			const accepted = new Date();
			for (const membership of [
				// The guest belongs to the other organization, not the project's.
				{
					projectId: PA,
					userId: USERS.guest,
					acceptedAt: accepted,
					expiresAt: null,
				},
				{
					projectId: PA2,
					userId: USERS.guest,
					acceptedAt: accepted,
					expiresAt: null,
				},
				{
					projectId: PB,
					userId: USERS.otherGuest,
					acceptedAt: accepted,
					expiresAt: null,
				},
				{
					projectId: PA,
					userId: USERS.expired,
					acceptedAt: accepted,
					expiresAt: new Date(Date.now() - 60_000),
				},
				{
					projectId: PA,
					userId: USERS.pending,
					acceptedAt: null,
					expiresAt: null,
				},
			]) {
				await db.projectMember.create({
					data: {
						...membership,
						role: "EDITOR",
						invitedBy: USERS.owner,
					},
				});
			}
		});

		afterAll(async () => {
			// Projects cascade to every Overview row.
			await db.project.deleteMany({
				where: { id: { in: [PA, PA2, PB] } },
			});
			await db.organization.deleteMany({
				where: { id: { in: [ORG_A, ORG_B] } },
			});
			await db.user.deleteMany({
				where: { id: { in: Object.values(USERS) } },
			});
		});

		describe("row-level security (restricted role)", () => {
			const orgA: TenantCtx = {
				type: "organization",
				tenantId: ORG_A,
				userId: USERS.owner,
			};
			const orgB: TenantCtx = {
				type: "organization",
				tenantId: ORG_B,
				userId: USERS.ownerB,
			};
			// A guest of PA whose session organization is their own, ORG_B.
			const guestInOrgB: TenantCtx = {
				type: "organization",
				tenantId: ORG_B,
				userId: USERS.guest,
			};
			const personal = (userId: string): TenantCtx => ({
				type: "personal",
				tenantId: userId,
				userId,
			});

			let targetItemId: string;

			class Rollback extends Error {}

			/** Run `fn` under RLS and roll it back; report whether RLS denied it. */
			async function attempt(
				ctx: TenantCtx,
				fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
			): Promise<"ok" | "denied"> {
				try {
					await asRlsRole(ctx, async (tx) => {
						await fn(tx);
						throw new Rollback();
					});
				} catch (error) {
					if (error instanceof Rollback) {
						return "ok";
					}
					if (/row-level security/i.test(errorText(error))) {
						return "denied";
					}
					throw error;
				}
				return "ok";
			}

			beforeAll(async () => {
				const policies = await db.$queryRaw<{ tablename: string }[]>`
					SELECT tablename::text AS tablename FROM pg_policies
					WHERE tablename = ANY(${[...TABLES]}::text[])
					AND policyname = 'tenant_isolation'`;
				if (policies.length !== TABLES.length) {
					throw new Error(
						"Overview RLS policies are missing: run apply:rls against this database first",
					);
				}
				await ensureRlsTestRole();

				await db.projectOverviewSettings.create({
					data: {
						projectId: PA,
						organizationId: ORG_A,
						refreshMode: "RECOMMEND_TO_BE",
						changedById: USERS.owner,
					},
				});
				targetItemId = (await item(PA, ORG_A, "React")).id;
				const completed = await run(PA, ORG_A, "COMPLETED");
				await recommendation(PA, ORG_A, `rls-${RUN}`, {
					targetItemId,
					targetLabelSnapshot: "React",
					firstRunId: completed.id,
					lastRunId: completed.id,
				});
			});

			type Table = {
				name: (typeof TABLES)[number];
				count: (tx: Prisma.TransactionClient) => Promise<number>;
				insert: (
					tx: Prisma.TransactionClient,
					organizationId: string,
				) => Promise<unknown>;
			};

			const tables: Table[] = [
				{
					name: "project_overview_settings",
					count: (tx) =>
						tx.projectOverviewSettings.count({
							where: { projectId: PA },
						}),
					// PA2: same organization, no settings row yet.
					insert: (tx, organizationId) =>
						tx.projectOverviewSettings.create({
							data: {
								projectId: PA2,
								organizationId,
								refreshMode: "DO_BOTH",
							},
						}),
				},
				{
					name: "project_overview_item",
					count: (tx) =>
						tx.projectOverviewItem.count({
							where: { projectId: PA },
						}),
					insert: (tx, organizationId) =>
						tx.projectOverviewItem.create({
							data: {
								projectId: PA,
								organizationId,
								section: "goals",
								label: "Ship the pilot",
								horizon: "UNSPECIFIED",
								origin: "PERSON",
								position: 0,
							},
						}),
				},
				{
					name: "project_overview_refresh_run",
					count: (tx) =>
						tx.projectOverviewRefreshRun.count({
							where: { projectId: PA },
						}),
					insert: (tx, organizationId) =>
						tx.projectOverviewRefreshRun.create({
							data: {
								projectId: PA,
								organizationId,
								trigger: "MANUAL",
								mode: "DO_BOTH",
								status: "FAILED",
								leaseExpiresAt: new Date(),
							},
						}),
				},
				{
					name: "project_overview_recommendation",
					count: (tx) =>
						tx.projectOverviewRecommendation.count({
							where: { projectId: PA },
						}),
					insert: (tx, organizationId) =>
						tx.projectOverviewRecommendation.create({
							data: {
								projectId: PA,
								organizationId,
								section: "brief",
								kind: "REPLACE_BRIEF",
								identityKey: `rls-insert-${organizationId}`,
								proposedValue: {
									kind: "REPLACE_BRIEF",
									text: "An example brief.",
								},
							},
						}),
				},
			];

			it.each(tables)(
				"$name: a session with no tie to the project reads none of its rows",
				async (table) => {
					const read = (ctx: TenantCtx) =>
						asRlsRole(ctx, table.count);
					expect(await read(orgA)).toBeGreaterThan(0);
					// Another organization, with or without a project of its own.
					expect(await read(orgB)).toBe(0);
					// A member of another organization's project.
					expect(await read(personal(USERS.otherGuest))).toBe(0);
					// An expired or a not yet accepted invitation to this project.
					expect(await read(personal(USERS.expired))).toBe(0);
					expect(await read(personal(USERS.pending))).toBe(0);
					// A person of the project's organization acting outside it.
					expect(await read(personal(USERS.colleague))).toBe(0);
					expect(
						await read({ type: "organization", tenantId: ORG_B }),
					).toBe(0);
					expect(await read({ type: "none" })).toBe(0);
				},
			);

			it.each(tables)(
				"$name: an accepted guest reads the project's rows from another session organization",
				async (table) => {
					expect(
						await asRlsRole(guestInOrgB, table.count),
					).toBeGreaterThan(0);
					expect(
						await asRlsRole(personal(USERS.guest), table.count),
					).toBeGreaterThan(0);
				},
			);

			it.each(tables)(
				"$name: a row whose organizationId is not its project's is refused",
				async (table) => {
					expect(
						await attempt(orgA, (tx) => table.insert(tx, ORG_A)),
					).toBe("ok");
					expect(
						await attempt(guestInOrgB, (tx) =>
							table.insert(tx, ORG_A),
						),
					).toBe("ok");
					expect(
						await attempt(orgA, (tx) => table.insert(tx, ORG_B)),
					).toBe("denied");
					// The guest's own session organization is not the project's.
					expect(
						await attempt(guestInOrgB, (tx) =>
							table.insert(tx, ORG_B),
						),
					).toBe("denied");
					expect(
						await attempt(orgB, (tx) => table.insert(tx, ORG_B)),
					).toBe("denied");
				},
			);
		});

		describe("hand-written constraints", () => {
			it("refuses a second RUNNING run for one project, and allows finished ones beside it", async () => {
				await run(PA2, ORG_A, "RUNNING");
				const refused = await rejection(run(PA2, ORG_A, "RUNNING"));
				expect(refused).toContain(
					"project_overview_refresh_run_one_running",
				);
				await run(PA2, ORG_A, "COMPLETED");
				await run(PA2, ORG_A, "FAILED");
				// Another project's run is unaffected.
				await run(PB, ORG_B, "RUNNING");
			});

			it("refuses a second PENDING recommendation for one item, and allows decided ones beside it", async () => {
				const target = await item(PA2, ORG_A, "Vue");
				await recommendation(PA2, ORG_A, `item-${RUN}-1`, {
					targetItemId: target.id,
				});
				const refused = await rejection(
					recommendation(PA2, ORG_A, `item-${RUN}-2`, {
						targetItemId: target.id,
					}),
				);
				expect(refused).toContain(
					"project_overview_recommendation_pending_target",
				);
				await recommendation(PA2, ORG_A, `item-${RUN}-3`, {
					targetItemId: target.id,
					status: "DECIDED",
					decision: "REJECT",
				});
			});

			it("refuses a second PENDING recommendation with one identity key", async () => {
				const key = `identity-${RUN}`;
				await recommendation(PA2, ORG_A, key);
				const refused = await rejection(
					recommendation(PA2, ORG_A, key),
				);
				expect(refused).toContain(
					"project_overview_recommendation_pending_identity",
				);
				await recommendation(PA2, ORG_A, key, { status: "SUPERSEDED" });
				// The same key in another project is another identity.
				await recommendation(PB, ORG_B, key);
			});

			it("refuses a recommendation that targets another project's item", async () => {
				const foreign = await item(PB, ORG_B, "Angular");
				const refused = await rejection(
					recommendation(PA2, ORG_A, `foreign-${RUN}`, {
						targetItemId: foreign.id,
					}),
				);
				expect(refused).toContain(
					"project_overview_recommendation_target_item_fkey",
				);
			});

			it("removing an item nulls only its recommendations' target and keeps the label snapshot", async () => {
				const target = await item(PA2, ORG_A, "Svelte");
				const pending = await recommendation(
					PA2,
					ORG_A,
					`gone-${RUN}`,
					{
						targetItemId: target.id,
						targetLabelSnapshot: "Svelte",
					},
				);
				await db.projectOverviewItem.delete({
					where: { id: target.id },
				});
				const after =
					await db.projectOverviewRecommendation.findUniqueOrThrow({
						where: { id: pending.id },
						select: {
							targetItemId: true,
							targetLabelSnapshot: true,
							projectId: true,
							status: true,
						},
					});
				expect(after).toEqual({
					targetItemId: null,
					targetLabelSnapshot: "Svelte",
					projectId: PA2,
					status: "PENDING",
				});
			});
		});

		describe("lifecycle", () => {
			it("a project with items, runs and undecided and decided recommendations is permanently deleted", async () => {
				const projectId = id("project-delete");
				await db.project.create({
					data: {
						id: projectId,
						name: "Example deleted project",
						userId: USERS.owner,
						organizationId: ORG_A,
						techStack: [],
						features: [],
						tags: [],
					},
				});
				await db.projectOverviewSettings.create({
					data: {
						projectId,
						organizationId: ORG_A,
						refreshMode: "DO_BOTH",
						changedById: USERS.owner,
					},
				});
				const first = await run(projectId, ORG_A, "COMPLETED");
				await run(projectId, ORG_A, "RUNNING");
				const flagged = await item(projectId, ORG_A, "Django");
				const decided = await recommendation(
					projectId,
					ORG_A,
					`delete-decided-${RUN}`,
					{
						kind: "ADD_ITEM",
						flagDetail: undefined,
						proposedValue: {
							kind: "ADD_ITEM",
							item: { label: "Redis", classification: "AS_IS" },
						},
						status: "DECIDED",
						decision: "ACCEPT",
						decidedById: USERS.owner,
						decidedAt: new Date(),
						decisionActorType: "PERSON",
						firstRunId: first.id,
						lastRunId: first.id,
					},
				);
				// The item the accepted addition created points back at it, and
				// an undecided flag targets the other item.
				await item(projectId, ORG_A, "Redis", {
					origin: "RECOMMENDATION",
					classification: "AS_IS",
					sourceRecommendationId: decided.id,
				});
				await recommendation(
					projectId,
					ORG_A,
					`delete-pending-${RUN}`,
					{
						targetItemId: flagged.id,
						targetLabelSnapshot: "Django",
						firstRunId: first.id,
						lastRunId: first.id,
					},
				);

				await db.project.delete({ where: { id: projectId } });

				const left = await Promise.all([
					db.projectOverviewSettings.count({ where: { projectId } }),
					db.projectOverviewItem.count({ where: { projectId } }),
					db.projectOverviewRefreshRun.count({
						where: { projectId },
					}),
					db.projectOverviewRecommendation.count({
						where: { projectId },
					}),
				]);
				expect(left).toEqual([0, 0, 0, 0]);
			});

			it("deleting a person keeps the rows and nulls who acted", async () => {
				const leaver = id("leaver");
				await db.user.create({
					data: {
						id: leaver,
						name: leaver,
						email: `${leaver}@example.com`,
						emailVerified: true,
						createdAt: new Date(),
						updatedAt: new Date(),
					},
				});
				const started = await db.projectOverviewRefreshRun.create({
					data: {
						projectId: PA2,
						organizationId: ORG_A,
						trigger: "MANUAL",
						mode: "DO_BOTH",
						status: "FAILED",
						startedById: leaver,
						leaseExpiresAt: new Date(),
					},
				});
				const decided = await recommendation(
					PA2,
					ORG_A,
					`leaver-${RUN}`,
					{
						status: "DECIDED",
						decision: "KEEP",
						decidedById: leaver,
					},
				);
				await db.user.delete({ where: { id: leaver } });
				expect(
					(
						await db.projectOverviewRefreshRun.findUniqueOrThrow({
							where: { id: started.id },
						})
					).startedById,
				).toBeNull();
				expect(
					(
						await db.projectOverviewRecommendation.findUniqueOrThrow(
							{
								where: { id: decided.id },
							},
						)
					).decidedById,
				).toBeNull();
			});
		});
	},
);
