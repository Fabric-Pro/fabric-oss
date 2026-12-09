/**
 * Real-Postgres integration test for the Overview read (Fizzy #2188).
 *
 * The read is one read-only snapshot that writes nothing: opening the
 * Overview never syncs, never refreshes and never touches the project row.
 * Drift between the legacy columns and the items is merged in memory, and an
 * undecided recommendation whose item the columns no longer hold is reported
 * as outdated without being stored as such. Superseded and outdated
 * recommendations are selected relative to the last completed refresh.
 *
 * The refresh-mode writer (`setOverviewRefreshMode`) is tested here too: the
 * first change creates the settings row in the project's organization, a
 * no-op writes nothing, and a trashed or draft project is refused.
 *
 * Every project is fresh per case, so each case reads only rows it created.
 * Self-skips without a reachable DATABASE_URL.
 *
 * Run with:
 *   cross-env RUN_DB_INTEGRATION=1 dotenv -c -e ../../.env.local -- \
 *     vitest run __tests__/project-overview-read.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../prisma/client";
import { withOverviewProjectLock } from "../prisma/queries/projects/overview-items";
import {
	loadProjectOverviewRows,
	readProjectOverview,
} from "../prisma/queries/projects/overview-read";
import { setOverviewRefreshMode } from "../prisma/queries/projects/overview-settings";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";

const RUN = `${Date.now()}-${process.pid}`;
const id = (name: string) => `overview-read-${name}-${RUN}`;

const OWNER = id("owner");
const ORG_A = id("org-a");

const projectIds: string[] = [];
let projectCounter = 0;
let recommendationCounter = 0;

async function makeProject(
	seed: {
		goals?: string | null;
		techStack?: string[];
		features?: string[];
		description?: string | null;
		status?: "ACTIVE" | "DRAFT";
		deletedAt?: Date | null;
	} = {},
): Promise<string> {
	projectCounter += 1;
	const projectId = id(`project-${projectCounter}`);
	await db.project.create({
		data: {
			id: projectId,
			name: `Example project ${projectCounter}`,
			userId: OWNER,
			organizationId: ORG_A,
			status: seed.status ?? "ACTIVE",
			deletedAt: seed.deletedAt ?? null,
			description: seed.description ?? null,
			goals: seed.goals === undefined ? null : seed.goals,
			techStack: seed.techStack ?? [],
			features: seed.features ?? [],
			projectTypes: [],
			tags: [],
		},
	});
	projectIds.push(projectId);
	return projectId;
}

/** Sync only: what every write runs first. */
async function sync(projectId: string) {
	const result = await withOverviewProjectLock(projectId, async () => ({
		status: "ok" as const,
	}));
	expect(result).toEqual({ status: "ok" });
}

async function rowCounts(projectId: string) {
	const where = { projectId };
	return {
		items: await db.projectOverviewItem.count({ where }),
		runs: await db.projectOverviewRefreshRun.count({ where }),
		recommendations: await db.projectOverviewRecommendation.count({
			where,
		}),
		settings: await db.projectOverviewSettings.count({ where }),
	};
}

function projectRow(projectId: string) {
	return db.project.findUniqueOrThrow({
		where: { id: projectId },
		select: {
			updatedAt: true,
			goals: true,
			techStack: true,
			features: true,
			projectTypes: true,
			description: true,
		},
	});
}

function itemOf(projectId: string, label: string) {
	return db.projectOverviewItem.findFirstOrThrow({
		where: { projectId, label },
	});
}

function recommendation(
	projectId: string,
	extra: {
		status?: string;
		statusReason?: string | null;
		targetItemId?: string | null;
		lastRunId?: string | null;
	} = {},
) {
	recommendationCounter += 1;
	return db.projectOverviewRecommendation.create({
		data: {
			projectId,
			organizationId: ORG_A,
			section: "techStack",
			kind: "FLAG_ITEM",
			targetItemId: extra.targetItemId ?? null,
			targetLabelSnapshot: "Postgres",
			identityKey: `read-${RUN}-${recommendationCounter}`,
			status: extra.status ?? "PENDING",
			statusReason: extra.statusReason ?? null,
			lastRunId: extra.lastRunId ?? null,
			flagDetail: { flagType: "STALE", conflictSubject: "TEXT" },
		},
	});
}

/** `updatedAt` is Prisma-managed, so pin it with SQL. */
async function setUpdatedAt(recommendationId: string, at: Date) {
	await db.$executeRaw`UPDATE "project_overview_recommendation" SET "updatedAt" = ${at} WHERE "id" = ${recommendationId}`;
}

function run(
	projectId: string,
	fields: {
		status: "RUNNING" | "COMPLETED" | "FAILED";
		startedAt: Date;
		completedAt?: Date | null;
		leaseExpiresAt?: Date;
		errorCode?: string | null;
		sectionOutcomes?: object;
	},
) {
	return db.projectOverviewRefreshRun.create({
		data: {
			projectId,
			organizationId: ORG_A,
			trigger: "MANUAL",
			mode: "DO_BOTH",
			status: fields.status,
			startedAt: fields.startedAt,
			completedAt: fields.completedAt ?? null,
			leaseExpiresAt:
				fields.leaseExpiresAt ??
				new Date(fields.startedAt.getTime() + 60 * 60 * 1000),
			errorCode: fields.errorCode ?? null,
			...(fields.sectionOutcomes
				? { sectionOutcomes: fields.sectionOutcomes }
				: {}),
		},
	});
}

const at = (iso: string) => new Date(iso);

describe.skipIf(!hasReachableDatabaseUrl())(
	"Overview read and refresh mode (real Postgres, Fizzy #2188)",
	() => {
		beforeAll(async () => {
			const present = await db.$queryRaw<{ name: string | null }[]>`
				SELECT to_regclass('public.project_overview_item')::text AS name`;
			if (!present[0]?.name) {
				throw new Error(
					"project_overview_item is missing: apply the *_add_project_overview_refresh migration to this database first",
				);
			}
			const now = new Date();
			await db.user.create({
				data: {
					id: OWNER,
					name: OWNER,
					email: `${OWNER}@example.com`,
					emailVerified: true,
					createdAt: now,
					updatedAt: now,
				},
			});
			await db.organization.create({
				data: {
					id: ORG_A,
					name: "Example org",
					slug: ORG_A,
					createdAt: now,
				},
			});
		});

		afterAll(async () => {
			await db.project.deleteMany({ where: { id: { in: projectIds } } });
			await db.organization.deleteMany({ where: { id: ORG_A } });
			await db.user.deleteMany({ where: { id: OWNER } });
		});

		it("reads a never-refreshed project with legacy content as Not classified entries in one snapshot and writes nothing", async () => {
			const projectId = await makeProject({
				description: "An example brief.",
				goals: "Ship the pilot\n\nGrow to ten teams",
				techStack: ["React", "Postgres", "React"],
				features: ["Sign in"],
			});
			const before = await projectRow(projectId);
			const countsBefore = await rowCounts(projectId);

			const snapshot = await readProjectOverview(projectId);
			// A second read sees the same merged view: nothing was persisted
			// in between.
			const again = await readProjectOverview(projectId);

			expect(countsBefore).toEqual({
				items: 0,
				runs: 0,
				recommendations: 0,
				settings: 0,
			});
			expect(await rowCounts(projectId)).toEqual(countsBefore);
			expect(await projectRow(projectId)).toEqual(before);
			expect(again).toEqual(snapshot);

			expect(snapshot).not.toBeNull();
			expect(snapshot?.organizationId).toBe(ORG_A);
			expect(snapshot?.description).toBe("An example brief.");
			expect(snapshot?.refreshMode).toBeNull();
			expect(snapshot?.runs).toEqual({
				lastCompleted: null,
				active: null,
				failedSinceLastCompleted: null,
			});
			expect(snapshot?.sections.techStack).toEqual([
				expect.objectContaining({
					itemId: null,
					label: "React",
					ordinal: 0,
					classification: "NONE",
					origin: "EXISTING_FIELD",
					revision: null,
				}),
				expect.objectContaining({
					itemId: null,
					label: "Postgres",
					ordinal: 0,
				}),
				expect.objectContaining({
					itemId: null,
					label: "React",
					ordinal: 1,
				}),
			]);
			// The whole legacy goals text is one verbatim goal, Unspecified.
			expect(snapshot?.sections.goals).toEqual([
				expect.objectContaining({
					itemId: null,
					label: "Ship the pilot\n\nGrow to ten teams",
					horizon: "UNSPECIFIED",
				}),
			]);
		});

		it("returns persisted items with their ids and revisions once a write has synced them", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			await sync(projectId);
			const react = await itemOf(projectId, "React");

			const snapshot = await readProjectOverview(projectId);

			expect(snapshot?.sections.techStack).toEqual([
				expect.objectContaining({
					itemId: react.id,
					label: "React",
					ordinal: 0,
					revision: react.revision,
					origin: "EXISTING_FIELD",
				}),
			]);
		});

		it("marks in memory as outdated the undecided recommendation whose item a column write removed, and writes nothing", async () => {
			const projectId = await makeProject({
				techStack: ["React", "Postgres"],
			});
			await sync(projectId);
			const postgres = await itemOf(projectId, "Postgres");
			const react = await itemOf(projectId, "React");
			const onPostgres = await recommendation(projectId, {
				targetItemId: postgres.id,
			});
			const onReact = await recommendation(projectId, {
				targetItemId: react.id,
			});
			// A column write while the flag was off: Postgres is gone, Go is new.
			await db.project.update({
				where: { id: projectId },
				data: { techStack: ["React", "Go"] },
			});
			const before = await projectRow(projectId);
			const countsBefore = await rowCounts(projectId);

			const snapshot = await readProjectOverview(projectId);

			expect(snapshot?.pending.map((row) => row.id)).toEqual([
				onReact.id,
			]);
			expect(snapshot?.outdated).toEqual([
				expect.objectContaining({
					id: onPostgres.id,
					status: "OUTDATED",
					statusReason: "ITEM_REMOVED_BY_COLUMN_WRITE",
					outdatedOnRead: true,
				}),
			]);
			expect(snapshot?.sections.techStack).toEqual([
				expect.objectContaining({ itemId: react.id, label: "React" }),
				expect.objectContaining({ itemId: null, label: "Go" }),
			]);

			// Nothing was stored: the recommendation is still PENDING, the
			// removed item still exists, the project row is untouched.
			const stored =
				await db.projectOverviewRecommendation.findUniqueOrThrow({
					where: { id: onPostgres.id },
				});
			expect(stored.status).toBe("PENDING");
			expect(stored.statusReason).toBeNull();
			expect(
				await db.projectOverviewItem.count({
					where: { id: postgres.id },
				}),
			).toBe(1);
			expect(await rowCounts(projectId)).toEqual(countsBefore);
			expect(await projectRow(projectId)).toEqual(before);
		});

		it("selects superseded and outdated recommendations relative to the last completed run and reports runs by status", async () => {
			const projectId = await makeProject({ techStack: ["Postgres"] });
			const now = at("2026-11-30T12:00:00.000Z");
			await run(projectId, {
				status: "COMPLETED",
				startedAt: at("2026-11-01T10:00:00.000Z"),
				completedAt: at("2026-11-01T10:05:00.000Z"),
			});
			const failedBefore = await run(projectId, {
				status: "FAILED",
				startedAt: at("2026-11-02T10:00:00.000Z"),
				errorCode: "PROVIDER_ERROR",
			});
			const lastCompleted = await run(projectId, {
				status: "COMPLETED",
				startedAt: at("2026-11-10T10:00:00.000Z"),
				completedAt: at("2026-11-10T10:05:00.000Z"),
				sectionOutcomes: {
					brief: { outcome: "NOT_ATTEMPTED" },
					goals: { outcome: "DETERMINED" },
					featureSnapshot: { outcome: "DETERMINED" },
					techStack: {
						outcome: "INSUFFICIENT_CONTEXT",
						reasons: ["not-connected"],
					},
					projectTypes: { outcome: "DETERMINED" },
				},
			});
			const failedAfter = await run(projectId, {
				status: "FAILED",
				startedAt: at("2026-11-20T10:00:00.000Z"),
				errorCode: "PROVIDER_ERROR",
			});
			// A RUNNING row whose lease expired is not an active refresh.
			await run(projectId, {
				status: "RUNNING",
				startedAt: at("2026-11-25T10:00:00.000Z"),
				leaseExpiresAt: at("2026-11-25T11:00:00.000Z"),
			});

			const supersededBefore = await recommendation(projectId, {
				status: "SUPERSEDED",
				statusReason: "VERDICT_CHANGED",
			});
			await setUpdatedAt(
				supersededBefore.id,
				at("2026-11-01T10:05:00.000Z"),
			);
			const supersededByLast = await recommendation(projectId, {
				status: "SUPERSEDED",
				statusReason: "VERDICT_CHANGED",
			});
			await setUpdatedAt(
				supersededByLast.id,
				at("2026-11-10T10:05:00.000Z"),
			);
			const outdatedBefore = await recommendation(projectId, {
				status: "OUTDATED",
				statusReason: "ITEM_CHANGED",
			});
			await setUpdatedAt(
				outdatedBefore.id,
				at("2026-11-05T09:00:00.000Z"),
			);
			const outdatedSince = await recommendation(projectId, {
				status: "OUTDATED",
				statusReason: "ITEM_CHANGED",
			});
			await setUpdatedAt(
				outdatedSince.id,
				at("2026-11-15T09:00:00.000Z"),
			);
			const decided = await recommendation(projectId, {
				status: "DECIDED",
			});
			await setUpdatedAt(decided.id, at("2026-11-15T09:00:00.000Z"));
			const pending = await recommendation(projectId);

			const snapshot = await readProjectOverview(projectId, { now });

			expect(snapshot?.runs.lastCompleted?.id).toBe(lastCompleted.id);
			expect(snapshot?.runs.lastCompleted?.sectionOutcomes).toMatchObject(
				{ techStack: { outcome: "INSUFFICIENT_CONTEXT" } },
			);
			expect(snapshot?.runs.active).toBeNull();
			expect(snapshot?.runs.failedSinceLastCompleted?.id).toBe(
				failedAfter.id,
			);
			expect(snapshot?.runs.failedSinceLastCompleted?.id).not.toBe(
				failedBefore.id,
			);
			expect(snapshot?.superseded.map((row) => row.id)).toEqual([
				supersededByLast.id,
			]);
			expect(snapshot?.outdated.map((row) => row.id)).toEqual([
				outdatedSince.id,
			]);
			expect(snapshot?.outdated[0]?.outdatedOnRead).toBe(false);
			expect(snapshot?.pending.map((row) => row.id)).toEqual([
				pending.id,
			]);
		});

		it("reports a RUNNING run within its lease as active, and no failure older than the last completed run", async () => {
			const projectId = await makeProject();
			const now = at("2026-11-30T12:00:00.000Z");
			await run(projectId, {
				status: "FAILED",
				startedAt: at("2026-11-29T10:00:00.000Z"),
			});
			await run(projectId, {
				status: "COMPLETED",
				startedAt: at("2026-11-30T10:00:00.000Z"),
				completedAt: at("2026-11-30T10:05:00.000Z"),
			});
			const running = await run(projectId, {
				status: "RUNNING",
				startedAt: at("2026-11-30T11:50:00.000Z"),
				leaseExpiresAt: at("2026-11-30T12:50:00.000Z"),
			});

			const rows = await loadProjectOverviewRows(projectId, { now });

			expect(rows?.runs.active?.id).toBe(running.id);
			expect(rows?.runs.failedSinceLastCompleted).toBeNull();
		});

		it("returns null for a project that does not exist", async () => {
			expect(await readProjectOverview(id("missing"))).toBeNull();
		});

		describe("setting the refresh mode", () => {
			function settingsOf(projectId: string) {
				return db.projectOverviewSettings.findMany({
					where: { projectId },
					select: {
						id: true,
						organizationId: true,
						refreshMode: true,
						changedById: true,
					},
				});
			}

			it("writes nothing when Do Both is set on a project with no settings row", async () => {
				const projectId = await makeProject();

				const result = await setOverviewRefreshMode({
					projectId,
					mode: "DO_BOTH",
					changedById: OWNER,
				});

				expect(result).toEqual({
					status: "ok",
					previousMode: "DO_BOTH",
					mode: "DO_BOTH",
					changed: false,
				});
				expect(await settingsOf(projectId)).toEqual([]);
			});

			it("creates one row in the project's organization on the first change, then updates that row", async () => {
				const projectId = await makeProject();

				const first = await setOverviewRefreshMode({
					projectId,
					mode: "RECOMMEND_TO_BE",
					changedById: OWNER,
				});
				const created = await settingsOf(projectId);
				const second = await setOverviewRefreshMode({
					projectId,
					mode: "DETERMINE_FROM_CONTEXT",
					changedById: OWNER,
				});
				const repeated = await setOverviewRefreshMode({
					projectId,
					mode: "DETERMINE_FROM_CONTEXT",
					changedById: OWNER,
				});
				const updated = await settingsOf(projectId);

				expect(first).toEqual({
					status: "ok",
					previousMode: "DO_BOTH",
					mode: "RECOMMEND_TO_BE",
					changed: true,
				});
				expect(created).toEqual([
					{
						id: expect.any(String),
						organizationId: ORG_A,
						refreshMode: "RECOMMEND_TO_BE",
						changedById: OWNER,
					},
				]);
				expect(second).toEqual({
					status: "ok",
					previousMode: "RECOMMEND_TO_BE",
					mode: "DETERMINE_FROM_CONTEXT",
					changed: true,
				});
				expect(repeated).toMatchObject({ changed: false });
				expect(updated).toEqual([
					{ ...created[0], refreshMode: "DETERMINE_FROM_CONTEXT" },
				]);
				expect(
					(await readProjectOverview(projectId))?.refreshMode,
				).toBe("DETERMINE_FROM_CONTEXT");
			});

			it.each([
				["a trashed project", { deletedAt: new Date() }, "trashed"],
				["a draft project", { status: "DRAFT" as const }, "not_active"],
			])("refuses %s and writes no row", async (_what, seed, reason) => {
				const projectId = await makeProject(seed);

				const result = await setOverviewRefreshMode({
					projectId,
					mode: "RECOMMEND_TO_BE",
					changedById: OWNER,
				});

				expect(result).toEqual({ status: "refused", reason });
				expect(await settingsOf(projectId)).toEqual([]);
			});

			it("answers not_found for a project that does not exist", async () => {
				expect(
					await setOverviewRefreshMode({
						projectId: id("missing-mode"),
						mode: "RECOMMEND_TO_BE",
						changedById: OWNER,
					}),
				).toEqual({ status: "not_found", target: "project" });
			});
		});
	},
);
