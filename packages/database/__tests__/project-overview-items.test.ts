/**
 * Real-Postgres integration test for Overview item sync and hand writes
 * (Fizzy #2188).
 *
 * Runs on the superuser connection the API and the worker use, which bypasses
 * row security: that is the point of the tenancy cases, which prove that the
 * writers themselves take the organization from the locked project row. The
 * policy itself is covered by `project-overview-tenant-rls.test.ts`.
 *
 * Every project is fresh per case, so each case reads only rows it created.
 * Self-skips without a reachable DATABASE_URL.
 *
 * Run with:
 *   cross-env RUN_DB_INTEGRATION=1 dotenv -c -e ../../.env.local -- \
 *     vitest run __tests__/project-overview-items.test.ts
 */

import { logger } from "@repo/logs";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { db } from "../prisma/client";
import { lockProjectRowBare } from "../prisma/queries/project-row-lock";
import {
	addOverviewItem,
	classifyOverviewItem,
	editOverviewItemText,
	type OverviewItemCommandResult,
	removeOverviewItem,
	setOverviewGoalHorizon,
	withOverviewProjectLock,
} from "../prisma/queries/projects/overview-items";
import {
	projectFeatures,
	projectGoals,
	projectProjectTypes,
	projectTechStack,
} from "../src/project-overview-sync";
import {
	createOrganizationContext,
	runWithTenantContext,
} from "../src/tenant-context";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";

const RUN = `${Date.now()}-${process.pid}`;
const id = (name: string) => `overview-items-${name}-${RUN}`;

const OWNER = id("owner");
const GUEST = id("guest");
const ORG_A = id("org-a");
const ORG_B = id("org-b");

const projectIds: string[] = [];
let projectCounter = 0;

interface ProjectSeed {
	goals?: string | null;
	techStack?: string[];
	features?: string[];
	projectTypes?: string[];
	status?: "ACTIVE" | "DRAFT" | "ARCHIVED";
	deletedAt?: Date | null;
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
			status: seed.status ?? "ACTIVE",
			deletedAt: seed.deletedAt ?? null,
			goals: seed.goals === undefined ? null : seed.goals,
			techStack: seed.techStack ?? [],
			features: seed.features ?? [],
			projectTypes: seed.projectTypes ?? [],
			tags: [],
		},
	});
	projectIds.push(projectId);
	return projectId;
}

function columnsOf(projectId: string) {
	return db.project.findUniqueOrThrow({
		where: { id: projectId },
		select: {
			goals: true,
			techStack: true,
			features: true,
			projectTypes: true,
			updatedAt: true,
		},
	});
}

function itemsOf(projectId: string) {
	return db.projectOverviewItem.findMany({
		where: { projectId },
		orderBy: [{ section: "asc" }, { position: "asc" }],
	});
}

function itemIn(
	items: Awaited<ReturnType<typeof itemsOf>>,
	section: string,
	label: string,
) {
	const found = items.find(
		(item) => item.section === section && item.label === label,
	);
	if (!found) {
		throw new Error(`no ${section} item "${label}"`);
	}
	return found;
}

/** Sync only: the lock and sync every write runs, then nothing else. */
async function sync(projectId: string) {
	const result = await withOverviewProjectLock(projectId, async () => ({
		status: "ok" as const,
	}));
	expect(result).toEqual({ status: "ok" });
}

function ok(result: OverviewItemCommandResult) {
	if (result.status !== "ok") {
		throw new Error(`expected ok, got ${JSON.stringify(result)}`);
	}
	return result;
}

let recommendationCounter = 0;

function pendingRecommendation(
	projectId: string,
	extra: {
		section?: string;
		kind?: string;
		targetItemId?: string | null;
		proposedValue?: object;
	} = {},
) {
	recommendationCounter += 1;
	return db.projectOverviewRecommendation.create({
		data: {
			projectId,
			organizationId: ORG_A,
			section: extra.section ?? "techStack",
			kind: extra.kind ?? "FLAG_ITEM",
			targetItemId: extra.targetItemId ?? null,
			identityKey: `items-${RUN}-${recommendationCounter}`,
			...(extra.kind === "ADD_ITEM"
				? { proposedValue: extra.proposedValue }
				: {
						flagDetail: {
							flagType: "STALE",
							conflictSubject: "TEXT",
						},
					}),
		},
	});
}

/** Every section's accepted item count equals its column's length. */
async function expectCountsMatchColumns(projectId: string) {
	const items = await itemsOf(projectId);
	const columns = await columnsOf(projectId);
	expect(projectTechStack(items)).toEqual(columns.techStack);
	expect(projectFeatures(items)).toEqual(columns.features);
	expect(projectProjectTypes(items)).toEqual(columns.projectTypes);
	expect(projectGoals(items)).toBe(columns.goals ?? "");
}

describe.skipIf(!hasReachableDatabaseUrl())(
	"Overview item sync and hand writes (real Postgres, Fizzy #2188)",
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
			for (const userId of [OWNER, GUEST]) {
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
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		afterAll(async () => {
			// Projects cascade to every Overview row.
			await db.project.deleteMany({ where: { id: { in: projectIds } } });
			await db.organization.deleteMany({
				where: { id: { in: [ORG_A, ORG_B] } },
			});
			await db.user.deleteMany({ where: { id: { in: [OWNER, GUEST] } } });
		});

		describe("sync", () => {
			it("materializes an entry written outside the item path as a Not classified item and leaves a pending recommendation on an unchanged item alone", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				await sync(projectId);
				const react = itemIn(
					await itemsOf(projectId),
					"techStack",
					"React",
				);
				const flag = await pendingRecommendation(projectId, {
					targetItemId: react.id,
				});

				await db.project.update({
					where: { id: projectId },
					data: { techStack: ["React", "Go"] },
				});
				await sync(projectId);

				const items = await itemsOf(projectId);
				const go = itemIn(items, "techStack", "Go");
				expect(go).toMatchObject({
					classification: "NONE",
					origin: "EXISTING_FIELD",
					organizationId: ORG_A,
				});
				expect(itemIn(items, "techStack", "React").id).toBe(react.id);
				const after =
					await db.projectOverviewRecommendation.findUniqueOrThrow({
						where: { id: flag.id },
					});
				expect(after.status).toBe("PENDING");
				expect(projectTechStack(items)).toEqual(["React", "Go"]);
			});

			it("materializes legacy goals with irregular blank lines and a React/react stack without writing a column", async () => {
				const goals = "  Ship the pilot\r\n\n\n\nGrow to ten teams  \n";
				const projectId = await makeProject({
					goals,
					techStack: ["React", "react"],
					features: ["Sign in", "", "  "],
					projectTypes: ["web"],
				});
				const before = await columnsOf(projectId);

				await sync(projectId);
				const first = await itemsOf(projectId);
				await sync(projectId);
				const second = await itemsOf(projectId);

				const after = await columnsOf(projectId);
				expect(after).toEqual(before);
				expect(after.goals).toBe(goals);
				expect(
					first.filter((item) => item.section === "goals"),
				).toHaveLength(1);
				expect(projectTechStack(first)).toEqual(["React", "react"]);
				expect(projectFeatures(first)).toEqual(["Sign in", "", "  "]);
				expect(second.map((item) => item.id).sort()).toEqual(
					first.map((item) => item.id).sort(),
				);
			});

			it("keeps the first and third goal when a whole-string write changes the second", async () => {
				const projectId = await makeProject({ goals: "" });
				for (const label of [
					"Ship the pilot",
					"Onboard a team",
					"Go live",
				]) {
					ok(
						await addOverviewItem({
							projectId,
							section: "goals",
							label,
						}),
					);
				}
				const seeded = await itemsOf(projectId);
				const first = itemIn(seeded, "goals", "Ship the pilot");
				const third = itemIn(seeded, "goals", "Go live");
				ok(
					await classifyOverviewItem({
						projectId,
						item: { itemId: first.id },
						classification: "AS_IS",
					}),
				);
				ok(
					await setOverviewGoalHorizon({
						projectId,
						item: { itemId: third.id },
						horizon: "SHORT_TERM",
					}),
				);
				const written =
					"Ship the pilot\n\nOnboard two teams\n\nGo live";
				await db.project.update({
					where: { id: projectId },
					data: { goals: written },
				});

				await sync(projectId);
				const items = await itemsOf(projectId);
				expect(items.map((item) => item.label)).toEqual([
					"Ship the pilot",
					"Onboard two teams",
					"Go live",
				]);
				expect(itemIn(items, "goals", "Ship the pilot")).toMatchObject({
					id: first.id,
					classification: "AS_IS",
					horizon: "UNSPECIFIED",
					revision: 2,
				});
				expect(itemIn(items, "goals", "Go live")).toMatchObject({
					id: third.id,
					classification: "NONE",
					horizon: "SHORT_TERM",
					revision: 2,
				});
				expect(
					itemIn(items, "goals", "Onboard two teams"),
				).toMatchObject({
					classification: "NONE",
					horizon: "UNSPECIFIED",
					origin: "EXISTING_FIELD",
				});
				expect((await columnsOf(projectId)).goals).toBe(written);

				await sync(projectId);
				expect(
					(await itemsOf(projectId)).map((item) => item.id),
				).toEqual(items.map((item) => item.id));
			});

			it("removes an item whose entry an outside write removed and outdates its pending recommendation", async () => {
				const projectId = await makeProject({
					features: ["Sign in", "Reports"],
				});
				await sync(projectId);
				const reports = itemIn(
					await itemsOf(projectId),
					"featureSnapshot",
					"Reports",
				);
				const flag = await pendingRecommendation(projectId, {
					section: "featureSnapshot",
					targetItemId: reports.id,
				});

				await db.project.update({
					where: { id: projectId },
					data: { features: ["Sign in"] },
				});
				await sync(projectId);

				const items = await itemsOf(projectId);
				expect(items.map((item) => item.label)).toEqual(["Sign in"]);
				const after =
					await db.projectOverviewRecommendation.findUniqueOrThrow({
						where: { id: flag.id },
					});
				expect(after).toMatchObject({
					status: "OUTDATED",
					statusReason: "ITEM_REMOVED_BY_COLUMN_WRITE",
					targetItemId: null,
				});
			});

			it("removes a classified item at the next sync after a stale whole array, and logs the removal with project and section", async () => {
				const projectId = await makeProject({
					techStack: ["React", "Go"],
				});
				await sync(projectId);
				const go = itemIn(await itemsOf(projectId), "techStack", "Go");
				ok(
					await classifyOverviewItem({
						projectId,
						item: { itemId: go.id },
						classification: "AS_IS",
					}),
				);
				const warn = vi.spyOn(logger, "warn");

				// A tab opened before the classification sends the array it read.
				await db.project.update({
					where: { id: projectId },
					data: { techStack: ["React"] },
				});
				// A refused write rolls its sync back, so it logs no removal.
				expect(
					await classifyOverviewItem({
						projectId,
						item: { itemId: go.id },
						classification: "TO_BE",
					}),
				).toEqual({ status: "not_found", target: "item" });
				expect(warn).not.toHaveBeenCalled();
				await sync(projectId);

				expect(
					(await itemsOf(projectId)).map((item) => item.label),
				).toEqual(["React"]);
				expect(warn).toHaveBeenCalledWith(
					"[project-overview] sync removed an item",
					expect.objectContaining({
						projectId,
						section: "techStack",
						itemId: go.id,
					}),
				);
			});

			it("writes an accepted To Be item to its column and never a pending recommendation", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				await pendingRecommendation(projectId, {
					kind: "ADD_ITEM",
					proposedValue: {
						kind: "ADD_ITEM",
						item: { label: "Terraform", classification: "TO_BE" },
					},
				});

				ok(
					await addOverviewItem({
						projectId,
						section: "techStack",
						label: "Kubernetes",
						classification: "TO_BE",
					}),
				);

				const columns = await columnsOf(projectId);
				expect(columns.techStack).toEqual(["React", "Kubernetes"]);
				expect(columns.techStack).not.toContain("Terraform");
				expect(
					(await itemsOf(projectId)).map((item) => item.label),
				).not.toContain("Terraform");
			});
		});

		describe("tenancy and project state", () => {
			it("writes a guest's rows with the project's organization, and no row disagrees with its project through the bypassing client", async () => {
				const projectId = await makeProject({
					techStack: ["React"],
					goals: "Ship the pilot",
				});
				// The guest's session organization is their own, not the project's.
				const result = await runWithTenantContext(
					createOrganizationContext(ORG_B, GUEST),
					() =>
						addOverviewItem({
							projectId,
							section: "techStack",
							label: "Go",
						}),
				);
				ok(result);

				const items = await itemsOf(projectId);
				expect(items.length).toBeGreaterThan(1);
				expect(
					new Set(items.map((item) => item.organizationId)),
				).toEqual(new Set([ORG_A]));
				for (const table of [
					"project_overview_item",
					"project_overview_recommendation",
					"project_overview_refresh_run",
					"project_overview_settings",
				]) {
					const mismatched = await db.$queryRawUnsafe<
						{ n: number }[]
					>(
						`SELECT count(*)::int AS n FROM "${table}" AS row JOIN "project" AS p ON p."id" = row."projectId" WHERE row."organizationId" IS DISTINCT FROM p."organizationId" AND p."id" = ANY($1::text[])`,
						projectIds,
					);
					expect(mismatched[0]?.n, table).toBe(0);
				}
			});

			it.each([
				[
					"a trashed project",
					{ deletedAt: new Date("2026-01-01T00:00:00Z") },
					"trashed",
				],
				["a draft project", { status: "DRAFT" as const }, "not_active"],
			])(
				"refuses %s and writes nothing",
				async (_label, seed, reason) => {
					const projectId = await makeProject({
						techStack: ["React"],
						...seed,
					});
					const before = await columnsOf(projectId);

					const result = await addOverviewItem({
						projectId,
						section: "techStack",
						label: "Go",
					});

					expect(result).toEqual({ status: "refused", reason });
					expect(await itemsOf(projectId)).toEqual([]);
					expect(await columnsOf(projectId)).toEqual(before);
				},
			);

			it("answers not found for a missing project", async () => {
				expect(
					await addOverviewItem({
						projectId: id("missing"),
						section: "techStack",
						label: "Go",
					}),
				).toEqual({ status: "not_found", target: "project" });
			});
		});

		describe("the project row lock", () => {
			it("returns busy and changes nothing when the lock cannot be taken in time", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				await sync(projectId);
				// An outside write sync would materialize, if it ran.
				await db.project.update({
					where: { id: projectId },
					data: { techStack: ["React", "Go"] },
				});
				const itemsBefore = await itemsOf(projectId);
				const before = await columnsOf(projectId);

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
					const result = await addOverviewItem(
						{ projectId, section: "techStack", label: "Rust" },
						{ lockTimeoutMs: 200 },
					);
					expect(result).toEqual({ status: "busy" });
				} finally {
					release();
					await holder;
				}

				expect(await itemsOf(projectId)).toEqual(itemsBefore);
				expect(await columnsOf(projectId)).toEqual(before);
			});

			it("serializes concurrent item writes on one project, and every one survives", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				const labels = ["Go", "Rust", "Postgres", "Redis", "Kafka"];

				const results = await Promise.all(
					labels.map((label) =>
						addOverviewItem({
							projectId,
							section: "techStack",
							label,
						}),
					),
				);

				for (const result of results) {
					ok(result);
				}
				const columns = await columnsOf(projectId);
				expect([...columns.techStack].sort()).toEqual(
					["React", ...labels].sort(),
				);
				const items = await itemsOf(projectId);
				expect(items.map((item) => item.label).sort()).toEqual(
					["React", ...labels].sort(),
				);
				await expectCountsMatchColumns(projectId);
			});
		});

		describe("item commands", () => {
			it("keeps the classification on a hand text edit, clears evidence and confidence, and bumps the revision", async () => {
				const projectId = await makeProject({ features: ["Sign in"] });
				await sync(projectId);
				const signIn = itemIn(
					await itemsOf(projectId),
					"featureSnapshot",
					"Sign in",
				);
				await db.projectOverviewItem.update({
					where: { id: signIn.id },
					data: {
						classification: "AS_IS",
						origin: "RECOMMENDATION",
						confidence: 0.8,
						rationale: "Seen in the example docs.",
						evidence: [
							{
								kind: "CONTEXT_SOURCE",
								sourceId: "source-1",
								label: "Example spec",
								sourceUpdatedAt: "2026-01-01T00:00:00.000Z",
							},
						],
					},
				});
				const flag = await pendingRecommendation(projectId, {
					section: "featureSnapshot",
					targetItemId: signIn.id,
				});

				const result = ok(
					await editOverviewItemText({
						projectId,
						// Addressed as an entry, not by id.
						item: {
							section: "featureSnapshot",
							label: "Sign in",
							ordinal: 0,
						},
						label: "Single sign-on",
					}),
				);

				expect(result.item).toMatchObject({
					id: signIn.id,
					label: "Single sign-on",
					classification: "AS_IS",
					origin: "PERSON",
					confidence: null,
					rationale: null,
					evidence: null,
					revision: signIn.revision + 1,
				});
				expect(result.outdatedRecommendationIds).toEqual([flag.id]);
				expect(result.columnWritten).toBe(true);
				expect((await columnsOf(projectId)).features).toEqual([
					"Single sign-on",
				]);
				expect(
					await db.projectOverviewRecommendation.findUniqueOrThrow({
						where: { id: flag.id },
					}),
				).toMatchObject({
					status: "OUTDATED",
					statusReason: "ITEM_CHANGED",
				});
			});

			it("refuses a stale text edit from a second editor and keeps the newer text, while a resent applied edit stays a no-op", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				await sync(projectId);
				const read = itemIn(
					await itemsOf(projectId),
					"techStack",
					"React",
				);

				// Two editors read the item at the same revision; the first saves.
				const first = ok(
					await editOverviewItemText({
						projectId,
						item: { itemId: read.id },
						label: "React 19",
						expectedRevision: read.revision,
					}),
				);
				expect(first.item?.revision).toBe(read.revision + 1);

				const stale = await editOverviewItemText({
					projectId,
					item: { itemId: read.id },
					label: "Preact",
					expectedRevision: read.revision,
				});

				expect(stale).toEqual({
					status: "conflict",
					target: "item",
					revision: read.revision + 1,
				});
				expect((await columnsOf(projectId)).techStack).toEqual([
					"React 19",
				]);
				expect(
					itemIn(await itemsOf(projectId), "techStack", "React 19"),
				).toMatchObject({ id: read.id, revision: read.revision + 1 });

				// The first editor resending its save is a no-op, not a conflict.
				const resent = ok(
					await editOverviewItemText({
						projectId,
						item: { itemId: read.id },
						label: "React 19",
						expectedRevision: read.revision,
					}),
				);
				expect(resent.changed).toBe(false);
			});

			it("refuses a stale classify, horizon or remove from a second editor and keeps the newer item, Fizzy #2188", async () => {
				const projectId = await makeProject({
					goals: "Ship the pilot",
					techStack: ["React"],
				});
				await sync(projectId);
				const goal = itemIn(
					await itemsOf(projectId),
					"goals",
					"Ship the pilot",
				);
				const tech = itemIn(
					await itemsOf(projectId),
					"techStack",
					"React",
				);

				// Someone else changes each item after it was read.
				ok(
					await classifyOverviewItem({
						projectId,
						item: { itemId: goal.id },
						classification: "AS_IS",
					}),
				);
				ok(
					await classifyOverviewItem({
						projectId,
						item: { itemId: tech.id },
						classification: "TO_BE",
					}),
				);
				const conflict = (item: { revision: number }) => ({
					status: "conflict",
					target: "item",
					revision: item.revision + 1,
				});

				expect(
					await classifyOverviewItem({
						projectId,
						item: { itemId: goal.id },
						classification: "TO_BE",
						expectedRevision: goal.revision,
					}),
				).toEqual(conflict(goal));
				expect(
					await setOverviewGoalHorizon({
						projectId,
						item: { itemId: goal.id },
						horizon: "LONG_TERM",
						expectedRevision: goal.revision,
					}),
				).toEqual(conflict(goal));
				expect(
					await removeOverviewItem({
						projectId,
						item: { itemId: tech.id },
						expectedRevision: tech.revision,
					}),
				).toEqual(conflict(tech));

				expect(
					itemIn(await itemsOf(projectId), "goals", "Ship the pilot"),
				).toMatchObject({
					classification: "AS_IS",
					horizon: "UNSPECIFIED",
					revision: goal.revision + 1,
				});
				expect((await columnsOf(projectId)).techStack).toEqual([
					"React",
				]);

				// A resent change that already applied stays a no-op.
				const resent = ok(
					await classifyOverviewItem({
						projectId,
						item: { itemId: tech.id },
						classification: "TO_BE",
						expectedRevision: tech.revision,
					}),
				);
				expect(resent.changed).toBe(false);
			});

			it("leaves features, goals and projectTypes byte-identical when one tech stack item is edited", async () => {
				const goals = "Ship the pilot  \n\n\n- with bullets\r\n";
				const projectId = await makeProject({
					goals,
					techStack: ["React", "Go"],
					features: ["Sign in", "Sign in", ""],
					projectTypes: ["web", "WEB"],
				});
				const before = await columnsOf(projectId);

				ok(
					await editOverviewItemText({
						projectId,
						item: { section: "techStack", label: "Go", ordinal: 0 },
						label: "Golang",
					}),
				);

				const after = await columnsOf(projectId);
				expect(after.techStack).toEqual(["React", "Golang"]);
				expect(after.goals).toBe(before.goals);
				expect(after.features).toEqual(before.features);
				expect(after.projectTypes).toEqual(before.projectTypes);
			});

			it("keeps each section's item count equal to its column length across adds, edits, removes and classifications", async () => {
				const projectId = await makeProject({
					goals: "Ship the pilot",
					techStack: ["React", "React"],
					features: ["Sign in"],
					projectTypes: ["web"],
				});

				ok(
					await addOverviewItem({
						projectId,
						section: "techStack",
						label: "Go",
					}),
				);
				ok(
					await addOverviewItem({
						projectId,
						section: "goals",
						label: "Go live",
					}),
				);
				ok(
					await removeOverviewItem({
						projectId,
						item: {
							section: "techStack",
							label: "React",
							ordinal: 1,
						},
					}),
				);
				ok(
					await classifyOverviewItem({
						projectId,
						item: {
							section: "featureSnapshot",
							label: "Sign in",
							ordinal: 0,
						},
						classification: "TO_BE",
					}),
				);
				ok(
					await addOverviewItem({
						projectId,
						section: "featureSnapshot",
						label: "Reports",
						classification: "AS_IS",
					}),
				);
				ok(
					await editOverviewItemText({
						projectId,
						item: {
							section: "projectTypes",
							label: "web",
							ordinal: 0,
						},
						label: "mobile",
					}),
				);
				ok(
					await removeOverviewItem({
						projectId,
						item: {
							section: "goals",
							label: "Ship the pilot",
							ordinal: 0,
						},
					}),
				);
				await expectCountsMatchColumns(projectId);

				const columns = await columnsOf(projectId);
				expect(columns).toMatchObject({
					goals: "Go live",
					techStack: ["React", "Go"],
					features: ["Sign in", "Reports"],
					projectTypes: ["mobile"],
				});

				// Removing the last goal writes the empty goals value.
				ok(
					await removeOverviewItem({
						projectId,
						item: {
							section: "goals",
							label: "Go live",
							ordinal: 0,
						},
					}),
				);
				expect((await columnsOf(projectId)).goals).toBe("");
				await expectCountsMatchColumns(projectId);
			});

			it("refuses a goal write that would exceed the bound and changes nothing", async () => {
				const projectId = await makeProject({
					goals: "x".repeat(9_990),
				});
				await sync(projectId);
				// Drift sync would materialize, if the refused write committed.
				await db.project.update({
					where: { id: projectId },
					data: { techStack: ["React"] },
				});
				const itemsBefore = await itemsOf(projectId);
				const before = await columnsOf(projectId);

				const added = await addOverviewItem({
					projectId,
					section: "goals",
					label: "Grow to ten teams",
				});
				const edited = await editOverviewItemText({
					projectId,
					item: {
						section: "goals",
						label: "x".repeat(9_990),
						ordinal: 0,
					},
					label: "y".repeat(10_001),
				});

				expect(added).toEqual({
					status: "invalid",
					reason: "goals_too_long",
				});
				expect(edited).toEqual({
					status: "invalid",
					reason: "goals_too_long",
				});
				expect(await itemsOf(projectId)).toEqual(itemsBefore);
				expect(await columnsOf(projectId)).toEqual(before);
			});

			it("refuses labels the item path does not accept", async () => {
				const projectId = await makeProject({ techStack: ["React"] });
				expect(
					await addOverviewItem({
						projectId,
						section: "techStack",
						label: "   ",
					}),
				).toEqual({ status: "invalid", reason: "empty_label" });
				expect(
					await addOverviewItem({
						projectId,
						section: "techStack",
						label: "x".repeat(501),
					}),
				).toEqual({ status: "invalid", reason: "label_too_long" });
				expect(
					await setOverviewGoalHorizon({
						projectId,
						item: {
							section: "techStack",
							label: "React",
							ordinal: 0,
						},
						horizon: "LONG_TERM",
					}),
				).toEqual({
					status: "invalid",
					reason: "horizon_not_applicable",
				});
				expect(
					await classifyOverviewItem({
						projectId,
						item: {
							section: "techStack",
							label: "React",
							ordinal: 1,
						},
						classification: "AS_IS",
					}),
				).toEqual({ status: "not_found", target: "item" });
				expect(await itemsOf(projectId)).toEqual([]);
			});
		});
	},
);
