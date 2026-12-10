/**
 * Real-Postgres integration test for Overview refresh runs (Fizzy #2188): the
 * claim, the guarded terminal transitions, and the completion transaction
 * that stores, merges, supersedes and suppresses recommendations.
 *
 * Runs on the superuser connection the API and the worker use, which bypasses
 * row security: the tenancy case proves the completion takes the organization
 * from the locked project row. Every project is fresh per case. Self-skips
 * without a reachable DATABASE_URL.
 *
 * Run with:
 *   RUN_DB_INTEGRATION=1 dotenv -c -e ../../.env.local -- \
 *     vitest run __tests__/project-overview-refresh-runs.test.ts
 */

import type { OverviewItemSection } from "@repo/utils/project-overview";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, Prisma } from "../prisma/client";
import { lockProjectRowBare } from "../prisma/queries/project-row-lock";
import {
	editOverviewItemText,
	removeOverviewItem,
	withOverviewProjectLock,
} from "../prisma/queries/projects/overview-items";
import {
	claimOverviewRefreshRun,
	completeOverviewRefreshRun,
	failOverviewRefreshRun,
	isOverviewTransientError,
	OVERVIEW_REFRESH_LEASE_MS,
	OVERVIEW_REFRESH_START_GAP_MS,
	OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS,
	OVERVIEW_SUPERSEDED_BY_NEW_VERDICT,
	overviewRecommendationSignature,
} from "../prisma/queries/projects/overview-refresh-runs";
import {
	type OverviewItemVerdict,
	type OverviewRefreshRecommendation,
	type OverviewRefreshResult,
	type OverviewSectionPlan,
	type OverviewVerdictSignature,
	overviewDescriptionHash,
	overviewIdentityKey,
	validateOverviewSectionOutput,
} from "../src/project-overview-rules";
import type { OverviewEvidence } from "../src/project-overview-schema";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";

const RUN = `${Date.now()}-${process.pid}`;
const id = (name: string) => `overview-runs-${name}-${RUN}`;

const OWNER = id("owner");
const ORG_A = id("org-a");
const ORG_B = id("org-b");

const projectIds: string[] = [];
let projectCounter = 0;

interface ProjectSeed {
	description?: string | null;
	goals?: string | null;
	techStack?: string[];
	features?: string[];
}

async function makeProject(seed: ProjectSeed = {}): Promise<string> {
	projectCounter += 1;
	const projectId = id(`project-${projectCounter}`);
	await db.project.create({
		data: {
			id: projectId,
			name: `Example project ${projectCounter}`,
			userId: OWNER,
			organizationId: ORG_A,
			status: "ACTIVE",
			description: seed.description ?? null,
			goals: seed.goals ?? null,
			techStack: seed.techStack ?? [],
			features: seed.features ?? [],
			projectTypes: [],
			tags: [],
		},
	});
	projectIds.push(projectId);
	// Materialize the items the way every write does.
	const synced = await withOverviewProjectLock(projectId, async () => ({
		status: "ok" as const,
	}));
	expect(synced).toEqual({ status: "ok" });
	return projectId;
}

function itemsOf(projectId: string) {
	return db.projectOverviewItem.findMany({
		where: { projectId },
		orderBy: [{ section: "asc" }, { position: "asc" }],
	});
}

async function itemFor(projectId: string, section: string, label: string) {
	const found = (await itemsOf(projectId)).find(
		(item) => item.section === section && item.label === label,
	);
	if (!found) {
		throw new Error(`no ${section} item "${label}"`);
	}
	return found;
}

function recommendationsOf(projectId: string) {
	return db.projectOverviewRecommendation.findMany({
		where: { projectId },
		orderBy: { createdAt: "asc" },
	});
}

function runOf(runId: string) {
	return db.projectOverviewRefreshRun.findUniqueOrThrow({
		where: { id: runId },
	});
}

function columnsOf(projectId: string) {
	return db.project.findUniqueOrThrow({
		where: { id: projectId },
		select: {
			description: true,
			goals: true,
			techStack: true,
			features: true,
			projectTypes: true,
		},
	});
}

// ---------------------------------------------------------------------------
// Result builders: the engine's contract, with real identity keys
// ---------------------------------------------------------------------------

const ALL_DETERMINED: OverviewRefreshResult["sectionOutcomes"] = {
	brief: { outcome: "DETERMINED" },
	goals: { outcome: "DETERMINED" },
	featureSnapshot: { outcome: "DETERMINED" },
	techStack: { outcome: "DETERMINED" },
	projectTypes: { outcome: "DETERMINED" },
};

function evidence(sourceId: string, sourceUpdatedAt: string): OverviewEvidence {
	return [
		{
			kind: "CONTEXT_SOURCE",
			sourceId,
			label: `Source ${sourceId}`,
			sourceUpdatedAt,
		},
	];
}

const OLD_SOURCE = "2026-01-01T00:00:00.000Z";

function result(
	recommendations: OverviewRefreshRecommendation[],
	verdicts: OverviewItemVerdict[] = [],
): OverviewRefreshResult {
	return {
		sectionOutcomes: ALL_DETERMINED,
		sourceCategories: ["CONTEXT_SOURCE"],
		recommendations,
		verdicts,
	};
}

interface ItemLike {
	id: string;
	section: string;
	label: string;
	revision: number;
}

function addition(
	section: OverviewItemSection,
	label: string,
	refs: OverviewEvidence = evidence("ctx-add", OLD_SOURCE),
): OverviewRefreshRecommendation {
	return {
		section,
		kind: "ADD_ITEM",
		targetItemId: null,
		targetLabelSnapshot: null,
		base: {
			kind: "NO_ITEM_WITH_LABEL",
			labelKey: label.toLowerCase(),
		},
		proposedValue: {
			kind: "ADD_ITEM",
			item: { label, classification: "AS_IS" },
		},
		flagDetail: null,
		rationale: "Seen in the sources.",
		confidence: 0.8,
		evidence: refs,
		identityKey: overviewIdentityKey({ section, kind: "ADD_ITEM", label }),
	};
}

function staleFlag(
	item: ItemLike,
	suggestion: string,
	refs: OverviewEvidence = evidence("ctx-flag", OLD_SOURCE),
): {
	recommendation: OverviewRefreshRecommendation;
	verdict: OverviewItemVerdict;
} {
	const section = item.section as OverviewItemSection;
	const signature: OverviewVerdictSignature = {
		kind: "FLAG_ITEM",
		flagType: "STALE",
		conflictSubject: "TEXT",
		classification: null,
		horizon: null,
		labelKey: suggestion.toLowerCase(),
	};
	return {
		recommendation: {
			section,
			kind: "FLAG_ITEM",
			targetItemId: item.id,
			targetLabelSnapshot: item.label,
			base: {
				kind: "ITEM_REVISION",
				itemId: item.id,
				revision: item.revision,
			},
			proposedValue: null,
			flagDetail: {
				flagType: "STALE",
				conflictSubject: "TEXT",
				suggestedValue: suggestion,
			},
			rationale: `Looks stale; maybe ${suggestion}.`,
			confidence: 0.7,
			evidence: refs,
			identityKey: overviewIdentityKey({
				section,
				kind: "FLAG_ITEM",
				itemId: item.id,
				revision: item.revision,
				flagType: "STALE",
				conflictSubject: "TEXT",
			}),
		},
		verdict: verdictFor(item, signature),
	};
}

function verdictFor(
	item: ItemLike,
	signature: OverviewVerdictSignature,
): OverviewItemVerdict {
	return {
		section: item.section as OverviewItemSection,
		itemId: item.id,
		revision: item.revision,
		signature,
		signatureKey: JSON.stringify(signature),
	};
}

function noChange(item: ItemLike): OverviewItemVerdict {
	return verdictFor(item, {
		kind: "NO_CHANGE",
		flagType: null,
		conflictSubject: null,
		classification: null,
		horizon: null,
		labelKey: null,
	});
}

function briefReplacement(
	description: string | null,
	text: string,
	refs: OverviewEvidence,
): OverviewRefreshRecommendation {
	const descriptionHash = overviewDescriptionHash(description);
	return {
		section: "brief",
		kind: "REPLACE_BRIEF",
		targetItemId: null,
		targetLabelSnapshot: null,
		base: { kind: "DESCRIPTION_HASH", descriptionHash },
		proposedValue: { kind: "REPLACE_BRIEF", text },
		flagDetail: null,
		rationale: "The sources describe the project more fully.",
		confidence: 0.6,
		evidence: refs,
		identityKey: overviewIdentityKey({
			section: "brief",
			kind: "REPLACE_BRIEF",
			descriptionHash,
		}),
	};
}

/** Hold the project row lock in another transaction while `act` runs. */
async function whileLocked<T>(
	projectId: string,
	act: () => Promise<T>,
): Promise<T> {
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let locked: () => void = () => {};
	const taken = new Promise<void>((resolve) => {
		locked = resolve;
	});
	const holder = db.$transaction(
		async (tx) => {
			await lockProjectRowBare(tx, projectId);
			locked();
			await held;
		},
		{ timeout: 20_000 },
	);
	await taken;
	try {
		return await act();
	} finally {
		release();
		await holder;
	}
}

// ---------------------------------------------------------------------------
// Run helpers
// ---------------------------------------------------------------------------

async function claim(
	projectId: string,
	extra: {
		mode?: "DO_BOTH" | "RECOMMEND_TO_BE" | "DETERMINE_FROM_CONTEXT";
		now?: Date;
	} = {},
) {
	const claimed = await claimOverviewRefreshRun({
		projectId,
		startedById: OWNER,
		workflowId: `overview-refresh-${projectId}`,
		...extra,
	});
	if (claimed.status !== "ok") {
		throw new Error(`expected a claim, got ${JSON.stringify(claimed)}`);
	}
	return claimed.run;
}

async function completeWith(
	projectId: string,
	produced: OverviewRefreshResult,
	runId?: string,
) {
	const id = runId ?? (await claim(projectId)).id;
	const completion = await completeOverviewRefreshRun({
		runId: id,
		projectId,
		organizationId: ORG_A,
		result: produced,
	});
	return { runId: id, completion };
}

/** A person's decision, written directly: deciding lands in a later change. */
async function decide(
	recommendationId: string,
	decision: "REJECT" | "KEEP",
	decidedAt: Date,
) {
	await db.projectOverviewRecommendation.update({
		where: { id: recommendationId },
		data: {
			status: "DECIDED",
			decision,
			decidedAt,
			decidedById: OWNER,
			decisionActorType: "PERSON",
		},
	});
}

describe.skipIf(!hasReachableDatabaseUrl())(
	"Overview refresh runs (real Postgres, Fizzy #2188)",
	() => {
		beforeAll(async () => {
			const indexes = await db.$queryRaw<{ indexdef: string }[]>`
				SELECT indexdef FROM pg_indexes
				WHERE tablename IN ('project_overview_refresh_run', 'project_overview_recommendation')`;
			const definitions = indexes.map((row) => row.indexdef).join("\n");
			// The one-RUNNING, one-PENDING-per-key and one-PENDING-per-target
			// partial unique indexes back the invariants these cases rely on.
			expect(definitions).toMatch(
				/UNIQUE INDEX \S+ ON public\.project_overview_refresh_run USING btree \("projectId"\) WHERE \(status = 'RUNNING'::text\)/,
			);
			expect(definitions).toMatch(
				/UNIQUE INDEX \S+ ON public\.project_overview_recommendation USING btree \("projectId", "identityKey"\) WHERE \(status = 'PENDING'::text\)/,
			);
			expect(definitions).toMatch(
				/UNIQUE INDEX \S+ ON public\.project_overview_recommendation USING btree \("targetItemId"\) WHERE \(status = 'PENDING'::text\)/,
			);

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
		});

		afterAll(async () => {
			await db.project.deleteMany({ where: { id: { in: projectIds } } });
			await db.organization.deleteMany({
				where: { id: { in: [ORG_A, ORG_B] } },
			});
			await db.user.deleteMany({ where: { id: OWNER } });
		});

		it("keeps the lease longer than the workflow's execution timeout plus the claim-to-start gap", () => {
			expect(OVERVIEW_REFRESH_LEASE_MS).toBeGreaterThan(
				OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS,
			);
			expect(OVERVIEW_REFRESH_LEASE_MS).toBeGreaterThanOrEqual(
				OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS +
					OVERVIEW_REFRESH_START_GAP_MS,
			);
		});

		it.each([
			[
				"a Prisma transaction timeout",
				new Prisma.PrismaClientKnownRequestError("timed out", {
					code: "P2028",
					clientVersion: "test",
				}),
			],
			[
				"a deadlock through the driver adapter",
				Object.assign(new Error("driver error"), {
					meta: { driverAdapterError: { cause: { code: "40P01" } } },
				}),
			],
			[
				"a lock wait past lock_timeout",
				Object.assign(new Error("lock"), { code: "55P03" }),
			],
		])("reads %s as transient", (_what, error) => {
			expect(isOverviewTransientError(error)).toBe(true);
		});

		it("does not read a unique violation or a plain error as transient", () => {
			expect(
				isOverviewTransientError(
					new Prisma.PrismaClientKnownRequestError("unique", {
						code: "P2002",
						clientVersion: "test",
					}),
				),
			).toBe(false);
			expect(isOverviewTransientError(new Error("boom"))).toBe(false);
		});

		describe("claim", () => {
			it("records a one-time override on the run and leaves the settings row unchanged", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				await db.projectOverviewSettings.create({
					data: {
						projectId,
						organizationId: ORG_A,
						refreshMode: "DO_BOTH",
						changedById: OWNER,
					},
				});
				const settingsBefore =
					await db.projectOverviewSettings.findUniqueOrThrow({
						where: { projectId },
					});

				const run = await claim(projectId, { mode: "RECOMMEND_TO_BE" });

				expect(run).toMatchObject({
					status: "RUNNING",
					mode: "RECOMMEND_TO_BE",
					modeOverridden: true,
					trigger: "MANUAL",
					startedById: OWNER,
					organizationId: ORG_A,
					workflowId: `overview-refresh-${projectId}`,
				});
				expect(
					await db.projectOverviewSettings.findUniqueOrThrow({
						where: { projectId },
					}),
				).toEqual(settingsBefore);
			});

			it("snapshots the project's default mode when no override is given, and an override equal to it is no override", async () => {
				const projectId = await makeProject();
				await db.projectOverviewSettings.create({
					data: {
						projectId,
						organizationId: ORG_A,
						refreshMode: "DETERMINE_FROM_CONTEXT",
					},
				});
				const first = await claim(projectId);
				expect(first).toMatchObject({
					mode: "DETERMINE_FROM_CONTEXT",
					modeOverridden: false,
				});
				await failOverviewRefreshRun({
					runId: first.id,
					projectId,
					errorCode: "PROVIDER_ERROR",
				});
				const second = await claim(projectId, {
					mode: "DETERMINE_FROM_CONTEXT",
				});
				expect(second.modeOverridden).toBe(false);
			});

			it("refuses a second start during a run with the active run's id and mode, even for another mode", async () => {
				const projectId = await makeProject();
				const active = await claim(projectId, {
					mode: "DETERMINE_FROM_CONTEXT",
				});

				const second = await claimOverviewRefreshRun({
					projectId,
					startedById: OWNER,
					workflowId: `overview-refresh-${projectId}`,
					mode: "RECOMMEND_TO_BE",
				});

				expect(second).toEqual({
					status: "in_progress",
					runId: active.id,
					mode: "DETERMINE_FROM_CONTEXT",
				});
				expect(
					await db.projectOverviewRefreshRun.count({
						where: { projectId },
					}),
				).toBe(1);
			});

			it("expires a RUNNING run past its lease and then claims", async () => {
				const projectId = await makeProject();
				const startedAt = new Date("2026-12-01T10:00:00.000Z");
				const stale = await claim(projectId, { now: startedAt });
				expect(stale.leaseExpiresAt.getTime()).toBe(
					startedAt.getTime() + OVERVIEW_REFRESH_LEASE_MS,
				);

				const later = new Date(
					startedAt.getTime() + OVERVIEW_REFRESH_LEASE_MS + 1_000,
				);
				const next = await claimOverviewRefreshRun({
					projectId,
					startedById: OWNER,
					workflowId: `overview-refresh-${projectId}`,
					now: later,
				});

				expect(next).toMatchObject({
					status: "ok",
					expiredRunId: stale.id,
					run: { status: "RUNNING" },
				});
				expect(await runOf(stale.id)).toMatchObject({
					status: "FAILED",
					errorCode: "LEASE_EXPIRED",
				});
			});

			it("hides a run left by the project's previous organization and expires it after its lease", async () => {
				const projectId = await makeProject();
				const startedAt = new Date("2026-12-01T10:00:00.000Z");
				const stale = await claim(projectId, { now: startedAt });
				await db.project.update({
					where: { id: projectId },
					data: { organizationId: ORG_B },
				});

				const during = await claimOverviewRefreshRun({
					projectId,
					startedById: OWNER,
					workflowId: `overview-refresh-${projectId}`,
					now: new Date(startedAt.getTime() + 1_000),
				});
				expect(during).toEqual({
					status: "in_progress",
					runId: null,
					mode: null,
				});

				const after = await claimOverviewRefreshRun({
					projectId,
					startedById: OWNER,
					workflowId: `overview-refresh-${projectId}`,
					now: new Date(
						startedAt.getTime() + OVERVIEW_REFRESH_LEASE_MS + 1_000,
					),
				});
				expect(after).toMatchObject({
					status: "ok",
					expiredRunId: null,
					run: { status: "RUNNING", organizationId: ORG_B },
				});
				expect(await runOf(stale.id)).toMatchObject({
					status: "FAILED",
					errorCode: "LEASE_EXPIRED",
				});
			});

			it("lets exactly one of two parallel starts claim; the other is told a run is in progress", async () => {
				const projectId = await makeProject();
				const start = (mode: "DO_BOTH" | "RECOMMEND_TO_BE") =>
					claimOverviewRefreshRun({
						projectId,
						startedById: OWNER,
						workflowId: `overview-refresh-${projectId}`,
						mode,
					});

				const outcomes = await Promise.all([
					start("DO_BOTH"),
					start("RECOMMEND_TO_BE"),
				]);

				const claimed = outcomes.filter(
					(outcome) => outcome.status === "ok",
				);
				const refused = outcomes.filter(
					(outcome) => outcome.status === "in_progress",
				);
				expect(claimed).toHaveLength(1);
				expect(refused).toHaveLength(1);
				const run = claimed[0]?.status === "ok" ? claimed[0].run : null;
				expect(refused[0]).toEqual({
					status: "in_progress",
					runId: run?.id,
					mode: run?.mode,
				});
			});

			it("answers busy and creates no row while the project lock is held elsewhere", async () => {
				const projectId = await makeProject();

				const claimed = await whileLocked(projectId, () =>
					claimOverviewRefreshRun(
						{
							projectId,
							startedById: OWNER,
							workflowId: `overview-refresh-${projectId}`,
						},
						{ lockTimeoutMs: 200 },
					),
				);

				expect(claimed).toEqual({ status: "busy" });
				expect(
					await db.projectOverviewRefreshRun.count({
						where: { projectId },
					}),
				).toBe(0);
			});

			it("refuses a trashed project before any row exists", async () => {
				const projectId = await makeProject();
				await db.project.update({
					where: { id: projectId },
					data: { deletedAt: new Date() },
				});
				expect(
					await claimOverviewRefreshRun({
						projectId,
						startedById: OWNER,
						workflowId: `overview-refresh-${projectId}`,
					}),
				).toEqual({ status: "refused", reason: "trashed" });
				expect(
					await db.projectOverviewRefreshRun.count({
						where: { projectId },
					}),
				).toBe(0);
			});
		});

		describe("failure", () => {
			it("ends a run whose workflow could not start FAILED with its code", async () => {
				const projectId = await makeProject();
				const run = await claim(projectId);

				expect(
					await failOverviewRefreshRun({
						runId: run.id,
						projectId,
						errorCode: "WORKFLOW_START_FAILED",
					}),
				).toEqual({ changed: true });
				expect(await runOf(run.id)).toMatchObject({
					status: "FAILED",
					errorCode: "WORKFLOW_START_FAILED",
				});
			});

			it("leaves undecided recommendations, items, columns and the last-refreshed time unchanged when a run fails after the engine produced output, and a new run can start", async () => {
				const projectId = await makeProject({
					techStack: ["React", "Postgres"],
					goals: "Ship the pilot",
				});
				const react = await itemFor(projectId, "techStack", "React");
				const flag = staleFlag(react, "React 19");
				const first = await completeWith(
					projectId,
					result([flag.recommendation], [flag.verdict]),
				);
				expect(first.completion).toMatchObject({ status: "completed" });
				const recommendationsBefore =
					await recommendationsOf(projectId);
				const itemsBefore = await itemsOf(projectId);
				const columnsBefore = await columnsOf(projectId);
				const lastCompleted = await runOf(first.runId);

				// The engine produced output; then the run failed before completion.
				const failing = await claim(projectId);
				const postgres = await itemFor(
					projectId,
					"techStack",
					"Postgres",
				);
				const produced = result(
					[staleFlag(postgres, "Postgres 17").recommendation],
					[noChange(react)],
				);
				expect(produced.recommendations).toHaveLength(1);
				await failOverviewRefreshRun({
					runId: failing.id,
					projectId,
					errorCode: "PROVIDER_ERROR",
				});
				// A completion arriving after the failure writes nothing.
				expect(
					await completeOverviewRefreshRun({
						runId: failing.id,
						projectId,
						organizationId: ORG_A,
						result: produced,
					}),
				).toEqual({ status: "not_running" });

				expect(await recommendationsOf(projectId)).toEqual(
					recommendationsBefore,
				);
				expect(await itemsOf(projectId)).toEqual(itemsBefore);
				expect(await columnsOf(projectId)).toEqual(columnsBefore);
				const newestCompleted =
					await db.projectOverviewRefreshRun.findFirst({
						where: { projectId, status: "COMPLETED" },
						orderBy: { startedAt: "desc" },
					});
				expect(newestCompleted?.id).toBe(lastCompleted.id);
				expect(newestCompleted?.completedAt).toEqual(
					lastCompleted.completedAt,
				);
				expect(await runOf(failing.id)).toMatchObject({
					status: "FAILED",
					errorCode: "PROVIDER_ERROR",
					sectionOutcomes: null,
				});

				const again = await claimOverviewRefreshRun({
					projectId,
					startedById: OWNER,
					workflowId: `overview-refresh-${projectId}`,
				});
				expect(again.status).toBe("ok");
			});

			it("leaves a COMPLETED run COMPLETED when a failure handler arrives after completion", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const { runId } = await completeWith(projectId, result([]));

				expect(
					await failOverviewRefreshRun({
						runId,
						projectId,
						errorCode: "PROVIDER_ERROR",
					}),
				).toEqual({ changed: false });
				expect(await runOf(runId)).toMatchObject({
					status: "COMPLETED",
					errorCode: null,
				});
			});
		});

		describe("completion", () => {
			it("marks the run COMPLETED with its section outcomes and source categories", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const { runId, completion } = await completeWith(
					projectId,
					result([addition("techStack", "Go")]),
				);

				expect(completion).toMatchObject({
					status: "completed",
					inserted: 1,
				});
				const run = await runOf(runId);
				expect(run).toMatchObject({
					status: "COMPLETED",
					sectionOutcomes: ALL_DETERMINED,
					sourceCategories: ["CONTEXT_SOURCE"],
				});
				expect(run.completedAt).not.toBeNull();
				const [stored] = await recommendationsOf(projectId);
				expect(stored).toMatchObject({
					status: "PENDING",
					kind: "ADD_ITEM",
					firstRunId: runId,
					lastRunId: runId,
					organizationId: ORG_A,
				});
			});

			it("writes each recommendation once when completion is delivered twice", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const react = await itemFor(projectId, "techStack", "React");
				const flag = staleFlag(react, "React 19");
				const produced = result(
					[flag.recommendation, addition("techStack", "Go")],
					[flag.verdict],
				);
				const { runId, completion } = await completeWith(
					projectId,
					produced,
				);
				expect(completion).toMatchObject({
					status: "completed",
					inserted: 2,
				});

				const again = await completeOverviewRefreshRun({
					runId,
					projectId,
					organizationId: ORG_A,
					result: produced,
				});

				expect(again).toEqual({ status: "not_running" });
				expect(await recommendationsOf(projectId)).toHaveLength(2);
			});

			it("drops the recommendation of an item edited by hand during the run, completes, and stores the untouched items' recommendations", async () => {
				const projectId = await makeProject({
					techStack: ["React", "Postgres"],
				});
				const react = await itemFor(projectId, "techStack", "React");
				const postgres = await itemFor(
					projectId,
					"techStack",
					"Postgres",
				);
				const run = await claim(projectId);
				const reactFlag = staleFlag(react, "React 19");
				const postgresFlag = staleFlag(postgres, "Postgres 17");

				const edited = await editOverviewItemText({
					projectId,
					item: { itemId: react.id },
					label: "React 18",
				});
				expect(edited.status).toBe("ok");

				const { completion } = await completeWith(
					projectId,
					result(
						[reactFlag.recommendation, postgresFlag.recommendation],
						[reactFlag.verdict, postgresFlag.verdict],
					),
					run.id,
				);

				expect(completion).toMatchObject({
					status: "completed",
					inserted: 1,
					dropped: 1,
				});
				const stored = await recommendationsOf(projectId);
				expect(stored.map((row) => row.targetItemId)).toEqual([
					postgres.id,
				]);
				expect((await runOf(run.id)).status).toBe("COMPLETED");
			});

			it("completes without a foreign-key failure when an item row is deleted and a column changes outside during the run, storing only recommendations whose base holds", async () => {
				const projectId = await makeProject({
					techStack: ["React", "Postgres"],
					features: ["Sign in"],
				});
				const react = await itemFor(projectId, "techStack", "React");
				const postgres = await itemFor(
					projectId,
					"techStack",
					"Postgres",
				);
				const run = await claim(projectId);
				const reactFlag = staleFlag(react, "React 19");
				const postgresFlag = staleFlag(postgres, "Postgres 17");

				// Postgres is removed by hand: its item row is deleted.
				const removed = await removeOverviewItem({
					projectId,
					item: { itemId: postgres.id },
				});
				expect(removed.status).toBe("ok");
				expect(
					await db.projectOverviewItem.count({
						where: { id: postgres.id },
					}),
				).toBe(0);
				// An outside write straight to a column: "Billing" lands in
				// features.
				await db.project.update({
					where: { id: projectId },
					data: { features: ["Sign in", "billing"] },
				});

				const { completion } = await completeWith(
					projectId,
					result(
						[
							reactFlag.recommendation,
							postgresFlag.recommendation,
							addition("featureSnapshot", "Billing"),
							addition("featureSnapshot", "Reports"),
						],
						[reactFlag.verdict, postgresFlag.verdict],
					),
					run.id,
				);

				expect(completion).toMatchObject({
					status: "completed",
					inserted: 2,
					dropped: 2,
				});
				const stored = await recommendationsOf(projectId);
				expect(
					stored.map((row) => row.targetItemId ?? row.kind).sort(),
				).toEqual(["ADD_ITEM", react.id].sort());
				expect(
					stored.some((row) => row.targetItemId === postgres.id),
				).toBe(false);
				expect((await runOf(run.id)).status).toBe("COMPLETED");
				expect(
					stored.find((row) => row.kind === "ADD_ITEM")
						?.proposedValue,
				).toMatchObject({ item: { label: "Reports" } });
			});

			it("answers busy, writes nothing and keeps the run RUNNING while the project lock is held elsewhere", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const run = await claim(projectId);

				const completion = await whileLocked(projectId, () =>
					completeOverviewRefreshRun(
						{
							runId: run.id,
							projectId,
							organizationId: ORG_A,
							result: result([addition("techStack", "Go")]),
						},
						{ lockTimeoutMs: 200 },
					),
				);

				expect(completion).toEqual({ status: "busy" });
				expect(await recommendationsOf(projectId)).toEqual([]);
				expect((await runOf(run.id)).status).toBe("RUNNING");
			});

			it("writes nothing and ends FAILED when the project was trashed during the run", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const run = await claim(projectId);
				await db.project.update({
					where: { id: projectId },
					data: { deletedAt: new Date() },
				});

				const { completion } = await completeWith(
					projectId,
					result([addition("techStack", "Go")]),
					run.id,
				);

				expect(completion).toEqual({
					status: "failed",
					errorCode: "PROJECT_UNAVAILABLE",
				});
				expect(await recommendationsOf(projectId)).toEqual([]);
				expect(await runOf(run.id)).toMatchObject({
					status: "FAILED",
					errorCode: "PROJECT_UNAVAILABLE",
					sectionOutcomes: null,
				});
			});

			it("writes nothing and ends FAILED when the workflow's organization is not the project's", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const run = await claim(projectId);

				const completion = await completeOverviewRefreshRun({
					runId: run.id,
					projectId,
					organizationId: ORG_B,
					result: result([addition("techStack", "Go")]),
				});

				expect(completion).toEqual({
					status: "failed",
					errorCode: "ORGANIZATION_MISMATCH",
				});
				expect(await recommendationsOf(projectId)).toEqual([]);
				expect((await runOf(run.id)).status).toBe("FAILED");
			});

			it("leaves no recommendation whose organization differs from its project's, read through the bypassing client", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const react = await itemFor(projectId, "techStack", "React");
				const flag = staleFlag(react, "React 19");
				await completeWith(
					projectId,
					result(
						[flag.recommendation, addition("techStack", "Go")],
						[flag.verdict],
					),
				);

				const mismatched = await db.$queryRaw<{ n: number }[]>`
					SELECT count(*)::int AS n
					FROM "project_overview_recommendation" AS row
					JOIN "project" AS p ON p."id" = row."projectId"
					WHERE row."organizationId" IS DISTINCT FROM p."organizationId"
					AND p."id" = ANY(${projectIds}::text[])`;
				expect(mismatched[0]?.n).toBe(0);
				expect(await recommendationsOf(projectId)).toHaveLength(2);
			});
		});

		describe("reconciliation across runs", () => {
			it("merges a re-proposed key into the existing undecided row with the new run's evidence, and supersedes it with the reason on a different verdict", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const react = await itemFor(projectId, "techStack", "React");
				const firstFlag = staleFlag(
					react,
					"React 19",
					evidence("ctx-1", OLD_SOURCE),
				);
				const first = await completeWith(
					projectId,
					result([firstFlag.recommendation], [firstFlag.verdict]),
				);

				const secondFlag = staleFlag(
					react,
					"React 19",
					evidence("ctx-2", "2026-02-01T00:00:00.000Z"),
				);
				const second = await completeWith(
					projectId,
					result([secondFlag.recommendation], [secondFlag.verdict]),
				);
				expect(second.completion).toMatchObject({
					status: "completed",
					merged: 1,
					inserted: 0,
				});
				const merged = await recommendationsOf(projectId);
				expect(merged).toHaveLength(1);
				expect(merged[0]).toMatchObject({
					status: "PENDING",
					firstRunId: first.runId,
					lastRunId: second.runId,
				});
				expect(
					(merged[0]?.evidence as Array<{ sourceId: string }>).map(
						(reference) => reference.sourceId,
					),
				).toEqual(["ctx-1", "ctx-2"]);

				// A run that does not mention the item leaves it alone.
				await completeWith(
					projectId,
					result([addition("techStack", "Go")]),
				);
				expect(
					(await recommendationsOf(projectId)).find(
						(row) => row.id === merged[0]?.id,
					)?.status,
				).toBe("PENDING");

				// A run whose verdict for the item differs supersedes it.
				const third = await completeWith(
					projectId,
					result([], [noChange(react)]),
				);
				expect(third.completion).toMatchObject({ superseded: 1 });
				const after =
					await db.projectOverviewRecommendation.findUniqueOrThrow({
						where: { id: merged[0]?.id ?? "" },
					});
				expect(after).toMatchObject({
					status: "SUPERSEDED",
					statusReason: OVERVIEW_SUPERSEDED_BY_NEW_VERDICT,
				});
			});

			it("supersedes a reworded update before storing the new one, although both share the identity key", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const react = await itemFor(projectId, "techStack", "React");
				const update = (label: string) => {
					const signature: OverviewVerdictSignature = {
						kind: "UPDATE_ITEM",
						flagType: null,
						conflictSubject: null,
						classification: "AS_IS",
						horizon: null,
						labelKey: label.toLowerCase(),
					};
					const recommendation: OverviewRefreshRecommendation = {
						section: "techStack",
						kind: "UPDATE_ITEM",
						targetItemId: react.id,
						targetLabelSnapshot: react.label,
						base: {
							kind: "ITEM_REVISION",
							itemId: react.id,
							revision: react.revision,
						},
						proposedValue: {
							kind: "UPDATE_ITEM",
							items: [{ label, classification: "AS_IS" }],
						},
						flagDetail: null,
						rationale: "package.json names it.",
						confidence: 0.9,
						evidence: evidence("ctx-code", OLD_SOURCE),
						identityKey: overviewIdentityKey({
							section: "techStack",
							kind: "UPDATE_ITEM",
							itemId: react.id,
							revision: react.revision,
						}),
					};
					return result(
						[recommendation],
						[verdictFor(react, signature)],
					);
				};
				await completeWith(projectId, update("React 18"));
				const { completion } = await completeWith(
					projectId,
					update("React 19"),
				);

				expect(completion).toMatchObject({
					superseded: 1,
					inserted: 1,
				});
				const rows = await recommendationsOf(projectId);
				expect(rows.map((row) => row.status)).toEqual([
					"SUPERSEDED",
					"PENDING",
				]);
			});

			it("keeps a rejected addition suppressed when proposed again citing only sources unchanged since the rejection, and stores it when a cited source changed after", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				await completeWith(
					projectId,
					result([
						addition(
							"techStack",
							"Kubernetes",
							evidence("ctx-1", OLD_SOURCE),
						),
					]),
				);
				const [first] = await recommendationsOf(projectId);
				const decidedAt = new Date("2026-06-01T00:00:00.000Z");
				await decide(first?.id ?? "", "REJECT", decidedAt);

				const unchanged = await completeWith(
					projectId,
					result([
						addition(
							"techStack",
							"Kubernetes",
							evidence("ctx-other", "2026-05-01T00:00:00.000Z"),
						),
					]),
				);
				expect(unchanged.completion).toMatchObject({
					suppressed: 1,
					inserted: 0,
				});
				expect(
					await db.projectOverviewRecommendation.count({
						where: { projectId, status: "PENDING" },
					}),
				).toBe(0);

				const changed = await completeWith(
					projectId,
					result([
						addition(
							"techStack",
							"Kubernetes",
							evidence("ctx-1", "2026-07-01T00:00:00.000Z"),
						),
					]),
				);
				expect(changed.completion).toMatchObject({ inserted: 1 });
				expect(
					await db.projectOverviewRecommendation.count({
						where: { projectId, status: "PENDING" },
					}),
				).toBe(1);
			});

			it("keeps a rejected addition suppressed when the cited source's row was written after the rejection but its content version is unchanged, and lets it return when the version changes", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const cited = (at: string, sourceVersion: string) =>
					evidence("ctx-versioned", at).map((reference) => ({
						...reference,
						sourceVersion,
					}));
				await completeWith(
					projectId,
					result([
						addition(
							"techStack",
							"Kubernetes",
							cited(OLD_SOURCE, "version-a"),
						),
					]),
				);
				const [first] = await recommendationsOf(projectId);
				expect(first?.evidence).toMatchObject([
					{ sourceVersion: "version-a" },
				]);
				await decide(
					first?.id ?? "",
					"REJECT",
					new Date("2026-06-01T00:00:00.000Z"),
				);

				// A bookkeeping write moved the row's time, not its content.
				const rewritten = await completeWith(
					projectId,
					result([
						addition(
							"techStack",
							"Kubernetes",
							cited("2026-07-01T00:00:00.000Z", "version-a"),
						),
					]),
				);
				expect(rewritten.completion).toMatchObject({
					suppressed: 1,
					inserted: 0,
				});

				const edited = await completeWith(
					projectId,
					result([
						addition(
							"techStack",
							"Kubernetes",
							cited("2026-07-02T00:00:00.000Z", "version-b"),
						),
					]),
				);
				expect(edited.completion).toMatchObject({
					suppressed: 0,
					inserted: 1,
				});
			});

			it("lets a rejected addition return when it cites a source added after the rejection, even with versions on both sides", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const versioned = (
					sourceId: string,
					at: string,
				): OverviewEvidence =>
					evidence(sourceId, at).map((reference) => ({
						...reference,
						sourceVersion: `version-${sourceId}`,
					}));
				await completeWith(
					projectId,
					result([
						addition(
							"techStack",
							"Kubernetes",
							versioned("ctx-1", OLD_SOURCE),
						),
					]),
				);
				const [first] = await recommendationsOf(projectId);
				await decide(
					first?.id ?? "",
					"REJECT",
					new Date("2026-06-01T00:00:00.000Z"),
				);

				const stillOld = await completeWith(
					projectId,
					result([
						addition("techStack", "Kubernetes", [
							...versioned("ctx-1", OLD_SOURCE),
							...versioned(
								"ctx-older",
								"2026-05-01T00:00:00.000Z",
							),
						]),
					]),
				);
				expect(stillOld.completion).toMatchObject({ suppressed: 1 });

				const added = await completeWith(
					projectId,
					result([
						addition("techStack", "Kubernetes", [
							...versioned("ctx-1", OLD_SOURCE),
							...versioned("ctx-new", "2026-07-01T00:00:00.000Z"),
						]),
					]),
				);
				expect(added.completion).toMatchObject({ inserted: 1 });
			});

			it("records the newest content version on an undecided row that a later run cites again, even when the source's time did not move", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const cited = (sourceVersion?: string): OverviewEvidence =>
					evidence("ctx-merged", OLD_SOURCE).map((reference) => ({
						...reference,
						...(sourceVersion ? { sourceVersion } : {}),
					}));
				await completeWith(
					projectId,
					result([addition("techStack", "Kubernetes", cited())]),
				);
				const merged = await completeWith(
					projectId,
					result([
						addition("techStack", "Kubernetes", cited("version-a")),
					]),
				);
				expect(merged.completion).toMatchObject({ merged: 1 });
				const [row] = await recommendationsOf(projectId);
				expect(row?.evidence).toMatchObject([
					{ sourceId: "ctx-merged", sourceVersion: "version-a" },
				]);
			});

			it("does not insert a rejected Brief replacement again while the description is unchanged, although reworded, and lets it return after the description changes", async () => {
				const description = "An example brief that is short.";
				const projectId = await makeProject({ description });
				await completeWith(
					projectId,
					result([
						briefReplacement(
							description,
							"A fuller brief.",
							evidence("ctx-1", OLD_SOURCE),
						),
					]),
				);
				const [first] = await recommendationsOf(projectId);
				await decide(first?.id ?? "", "REJECT", new Date());

				const reworded = await completeWith(
					projectId,
					result([
						briefReplacement(
							description,
							"An even fuller, reworded brief.",
							evidence("ctx-1", OLD_SOURCE),
						),
					]),
				);
				expect(reworded.completion).toMatchObject({
					suppressed: 1,
					inserted: 0,
				});

				const newDescription = "An example brief, edited by a person.";
				await db.project.update({
					where: { id: projectId },
					data: { description: newDescription },
				});
				const afterEdit = await completeWith(
					projectId,
					result([
						briefReplacement(
							newDescription,
							"A fuller brief again.",
							evidence("ctx-1", OLD_SOURCE),
						),
					]),
				);
				expect(afterEdit.completion).toMatchObject({ inserted: 1 });
			});

			it("drops a Brief replacement generated from a description that changed during the run", async () => {
				const description = "An example brief that is short.";
				const projectId = await makeProject({ description });
				const run = await claim(projectId);
				await db.project.update({
					where: { id: projectId },
					data: {
						description: "A brief a person rewrote meanwhile.",
					},
				});
				const { completion } = await completeWith(
					projectId,
					result([
						briefReplacement(
							description,
							"A fuller brief.",
							evidence("ctx-1", OLD_SOURCE),
						),
					]),
					run.id,
				);
				expect(completion).toMatchObject({ dropped: 1, inserted: 0 });
			});

			it("does not raise a kept Stale flag again with a differently worded suggestion while the item's revision is unchanged", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const react = await itemFor(projectId, "techStack", "React");
				const flag = staleFlag(react, "React 19");
				await completeWith(
					projectId,
					result([flag.recommendation], [flag.verdict]),
				);
				const [kept] = await recommendationsOf(projectId);
				await decide(kept?.id ?? "", "KEEP", new Date());

				const reworded = staleFlag(react, "React nineteen");
				const { completion } = await completeWith(
					projectId,
					result([reworded.recommendation], [reworded.verdict]),
				);

				expect(completion).toMatchObject({
					suppressed: 1,
					inserted: 0,
				});
				expect(
					await db.projectOverviewRecommendation.count({
						where: { projectId, status: "PENDING" },
					}),
				).toBe(0);
			});

			it("keeps a Stale flag from a Do Both run pending after a Recommend To Be run completes", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const react = await itemFor(projectId, "techStack", "React");
				const flag = staleFlag(react, "React 19");
				await completeWith(
					projectId,
					result([flag.recommendation], [flag.verdict]),
				);

				// Recommend To Be determines nothing, so it reaches no verdicts.
				const toBe = await claim(projectId, {
					mode: "RECOMMEND_TO_BE",
				});
				const { completion } = await completeWith(
					projectId,
					result([addition("techStack", "Rust")]),
					toBe.id,
				);

				expect(completion).toMatchObject({
					status: "completed",
					superseded: 0,
					inserted: 1,
				});
				const flagRow = (await recommendationsOf(projectId)).find(
					(row) => row.kind === "FLAG_ITEM",
				);
				expect(flagRow?.status).toBe("PENDING");
			});

			it("derives a stored recommendation's signature exactly as the rules derive the verdict it came from", async () => {
				const projectId = await makeProject({
					techStack: ["React", "Postgres"],
					goals: "Ship the pilot",
				});
				const items = (await itemsOf(projectId)).map((item) => ({
					id: item.id,
					section: item.section as OverviewItemSection,
					label: item.label,
					classification: item.classification as "NONE",
					horizon: item.horizon as "UNSPECIFIED" | null,
					revision: item.revision,
					origin: item.origin as "EXISTING_FIELD",
				}));
				const plan: OverviewSectionPlan = {
					outcome: { outcome: "DETERMINED" },
					determine: true,
					recommendToBe: true,
					absenceFlagsAllowed: false,
				};
				const refs = [
					{
						kind: "CODE_FILE" as const,
						sourceId: "package.json",
						label: "package.json",
						sourceUpdatedAt: OLD_SOURCE,
					},
				];
				const reactItem = items.find((item) => item.label === "React");
				const postgresItem = items.find(
					(item) => item.label === "Postgres",
				);
				const goal = items.find((item) => item.section === "goals");
				const tech = validateOverviewSectionOutput({
					section: "techStack",
					plan,
					items: items.filter((item) => item.section === "techStack"),
					additions: [],
					verdicts: [
						{
							itemId: reactItem?.id ?? "",
							action: "UPDATE",
							conflictSubject: null,
							labels: ["React 19"],
							classification: "AS_IS",
							horizon: null,
							rationale: "package.json pins 19.",
							confidence: 0.9,
							evidence: refs,
						},
						{
							itemId: postgresItem?.id ?? "",
							action: "FLAG_CONFLICTING",
							conflictSubject: "CLASSIFICATION",
							labels: [],
							classification: "TO_BE",
							horizon: null,
							rationale: "Planned, not used yet.",
							confidence: 0.6,
							evidence: refs,
						},
					],
				});
				const goals = validateOverviewSectionOutput({
					section: "goals",
					plan,
					items: items.filter((item) => item.section === "goals"),
					additions: [],
					verdicts: [
						{
							itemId: goal?.id ?? "",
							action: "FLAG_STALE",
							conflictSubject: "HORIZON",
							labels: [],
							classification: null,
							horizon: "LONG_TERM",
							rationale: "The pilot moved out.",
							confidence: 0.5,
							evidence: refs,
						},
					],
				});
				const recommendations = [
					...tech.recommendations,
					...goals.recommendations,
				];
				const verdicts = [...tech.verdicts, ...goals.verdicts];
				expect(recommendations).toHaveLength(3);
				await completeWith(
					projectId,
					result(recommendations, verdicts),
				);

				const stored = await recommendationsOf(projectId);
				expect(stored).toHaveLength(3);
				for (const row of stored) {
					const verdict = verdicts.find(
						(candidate) => candidate.itemId === row.targetItemId,
					);
					expect(overviewRecommendationSignature(row)).toEqual(
						verdict?.signature,
					);
				}

				// The same verdicts again change nothing: no supersede, all merged.
				const again = await completeWith(
					projectId,
					result(recommendations, verdicts),
				);
				expect(again.completion).toMatchObject({
					superseded: 0,
					merged: 3,
					inserted: 0,
				});
			});
		});
	},
);
