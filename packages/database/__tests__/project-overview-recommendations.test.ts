/**
 * Real-Postgres integration test for deciding Overview recommendations
 * (Fizzy #2188): the compare-and-set accept, rejection, keeping a flag,
 * removing a flagged item, the As Is rule at accept, and the once-per-section
 * column write, all under the project row lock in one transaction.
 *
 * Recommendations are produced the real way, by claiming and completing a
 * refresh run. Runs on the superuser connection the API uses, which bypasses
 * row security, so the tenancy case proves the item row takes the
 * organization of the locked project row. Every project is fresh per case.
 * Self-skips without a reachable DATABASE_URL.
 *
 * Run with:
 *   RUN_DB_INTEGRATION=1 dotenv -c -e ../../.env.local -- \
 *     vitest run __tests__/project-overview-recommendations.test.ts
 */

import {
	type OverviewItemSection,
	overviewLabelKey,
} from "@repo/utils/project-overview";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../prisma/client";
import { lockProjectRowBare } from "../prisma/queries/project-row-lock";
import {
	addOverviewItem,
	withOverviewProjectLock,
} from "../prisma/queries/projects/overview-items";
import {
	type DecideOverviewRecommendationsInput,
	type DecideOverviewRecommendationsResult,
	decideOverviewRecommendations,
	type OverviewDecisionRequest,
} from "../prisma/queries/projects/overview-recommendations";
import {
	claimOverviewRefreshRun,
	completeOverviewRefreshRun,
} from "../prisma/queries/projects/overview-refresh-runs";
import {
	type OverviewItemVerdict,
	type OverviewRefreshRecommendation,
	type OverviewVerdictSignature,
	overviewDescriptionHash,
	overviewIdentityKey,
} from "../src/project-overview-rules";
import type { OverviewEvidence } from "../src/project-overview-schema";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";

/**
 * Records the transactions the Overview writes open, and the `where` of every
 * recommendation `updateMany` inside them, while a recorder is active.
 */
const recorder = vi.hoisted(() => ({
	active: null as null | { transactions: number; updateWheres: unknown[] },
}));

type AnyWithRLSContext = (
	client: unknown,
	callback: (tx: never) => Promise<unknown>,
	options?: unknown,
) => Promise<unknown>;

vi.mock("../src/tenant-db", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/tenant-db")>();
	return {
		...actual,
		withRLSContext: ((
			client: unknown,
			callback: (tx: unknown) => Promise<unknown>,
			options?: unknown,
		) => {
			const active = recorder.active;
			if (!active) {
				return (actual.withRLSContext as AnyWithRLSContext)(
					client,
					callback,
					options,
				);
			}
			active.transactions += 1;
			return (actual.withRLSContext as AnyWithRLSContext)(
				client,
				(tx: Record<string, unknown>) => {
					const delegate = tx.projectOverviewRecommendation as Record<
						string,
						unknown
					>;
					const recommendations = new Proxy(delegate, {
						get(target, prop) {
							const value = Reflect.get(target, prop);
							if (prop === "updateMany") {
								return (args: { where: unknown }) => {
									active.updateWheres.push(args.where);
									return (
										value as (args: unknown) => unknown
									).call(target, args);
								};
							}
							return typeof value === "function"
								? value.bind(target)
								: value;
						},
					});
					return callback(
						new Proxy(tx, {
							get(target, prop) {
								return prop === "projectOverviewRecommendation"
									? recommendations
									: Reflect.get(target, prop);
							},
						}),
					);
				},
				options,
			);
		}) as typeof actual.withRLSContext,
	};
});

function recordTransactions() {
	const active = { transactions: 0, updateWheres: [] as unknown[] };
	recorder.active = active;
	return {
		get transactions() {
			return active.transactions;
		},
		updateWheres: active.updateWheres,
		stop: () => {
			recorder.active = null;
		},
	};
}

const RUN = `${Date.now()}-${process.pid}`;
const id = (name: string) => `overview-decide-${name}-${RUN}`;

const OWNER = id("owner");
const REVIEWER = id("reviewer");
const ORG_A = id("org-a");
const ORG_B = id("org-b");
const BRIEF_MAX = 10_000;

const projectIds: string[] = [];
let projectCounter = 0;

interface ProjectSeed {
	description?: string | null;
	goals?: string | null;
	techStack?: string[];
	features?: string[];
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
	const synced = await withOverviewProjectLock(projectId, async () => ({
		status: "ok" as const,
	}));
	expect(synced).toEqual({ status: "ok" });
	return projectId;
}

function itemsOf(projectId: string, section?: string) {
	return db.projectOverviewItem.findMany({
		where: { projectId, ...(section ? { section } : {}) },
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

function recommendationOf(recommendationId: string) {
	return db.projectOverviewRecommendation.findUniqueOrThrow({
		where: { id: recommendationId },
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
// Recommendations, produced through a completed refresh run
// ---------------------------------------------------------------------------

const OLD_SOURCE = "2026-01-01T00:00:00.000Z";

function contextEvidence(sourceId: string): OverviewEvidence {
	return [
		{
			kind: "CONTEXT_SOURCE",
			sourceId,
			label: `Source ${sourceId}`,
			sourceUpdatedAt: OLD_SOURCE,
		},
	];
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
	options: {
		classification?: "AS_IS" | "TO_BE";
		evidence?: OverviewEvidence;
	} = {},
): OverviewRefreshRecommendation {
	return {
		section,
		kind: "ADD_ITEM",
		targetItemId: null,
		targetLabelSnapshot: null,
		base: { kind: "NO_ITEM_WITH_LABEL", labelKey: overviewLabelKey(label) },
		proposedValue: {
			kind: "ADD_ITEM",
			item: { label, classification: options.classification ?? "TO_BE" },
		},
		flagDetail: null,
		rationale: "Seen in the sources.",
		confidence: 0.8,
		evidence: options.evidence ?? contextEvidence("ctx-add"),
		identityKey: overviewIdentityKey({ section, kind: "ADD_ITEM", label }),
	};
}

function update(item: ItemLike, label: string): OverviewRefreshRecommendation {
	const section = item.section as OverviewItemSection;
	return {
		section,
		kind: "UPDATE_ITEM",
		targetItemId: item.id,
		targetLabelSnapshot: item.label,
		base: {
			kind: "ITEM_REVISION",
			itemId: item.id,
			revision: item.revision,
		},
		proposedValue: {
			kind: "UPDATE_ITEM",
			items: [{ label, classification: "TO_BE" }],
		},
		flagDetail: null,
		rationale: "The sources name it differently.",
		confidence: 0.7,
		evidence: contextEvidence("ctx-update"),
		identityKey: overviewIdentityKey({
			section,
			kind: "UPDATE_ITEM",
			itemId: item.id,
			revision: item.revision,
		}),
	};
}

function staleFlag(
	item: ItemLike,
	suggestion?: string,
	refs: OverviewEvidence = contextEvidence("ctx-flag"),
): OverviewRefreshRecommendation {
	const section = item.section as OverviewItemSection;
	return {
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
			...(suggestion ? { suggestedValue: suggestion } : {}),
		},
		rationale: "Looks stale.",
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
	};
}

function briefReplacement(
	description: string | null,
	text: string,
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
		evidence: contextEvidence("ctx-brief"),
		identityKey: overviewIdentityKey({
			section: "brief",
			kind: "REPLACE_BRIEF",
			descriptionHash,
		}),
	};
}

function signatureOf(
	kind: OverviewVerdictSignature["kind"],
	labelKey: string | null = null,
): OverviewVerdictSignature {
	return {
		kind,
		flagType: kind === "FLAG_ITEM" ? "STALE" : null,
		conflictSubject: kind === "FLAG_ITEM" ? "TEXT" : null,
		classification: kind === "UPDATE_ITEM" ? "TO_BE" : null,
		horizon: null,
		labelKey,
	};
}

function verdict(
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

/**
 * Complete one refresh run producing these recommendations and return the
 * stored PENDING rows in the order given (matched by identity key).
 */
async function produce(
	projectId: string,
	recommendations: OverviewRefreshRecommendation[],
	verdicts: OverviewItemVerdict[] = [],
): Promise<string[]> {
	const claimed = await claimOverviewRefreshRun({
		projectId,
		startedById: OWNER,
		workflowId: `overview-refresh-${projectId}`,
	});
	if (claimed.status !== "ok") {
		throw new Error(`expected a claim, got ${JSON.stringify(claimed)}`);
	}
	const completion = await completeOverviewRefreshRun({
		runId: claimed.run.id,
		projectId,
		organizationId: ORG_A,
		result: {
			sectionOutcomes: {
				brief: { outcome: "DETERMINED" },
				goals: { outcome: "DETERMINED" },
				featureSnapshot: { outcome: "DETERMINED" },
				techStack: { outcome: "DETERMINED" },
				projectTypes: { outcome: "DETERMINED" },
			},
			sourceCategories: ["CONTEXT_SOURCE"],
			recommendations,
			verdicts,
		},
	});
	expect(completion.status).toBe("completed");
	const rows = await db.projectOverviewRecommendation.findMany({
		where: { projectId, status: "PENDING" },
	});
	return recommendations.map((recommendation) => {
		const row = rows.find(
			(candidate) => candidate.identityKey === recommendation.identityKey,
		);
		if (!row) {
			throw new Error(`not stored: ${recommendation.kind}`);
		}
		return row.id;
	});
}

function decide(
	projectId: string,
	decisions: OverviewDecisionRequest[],
	extra: Partial<DecideOverviewRecommendationsInput> = {},
) {
	return decideOverviewRecommendations({
		projectId,
		decidedById: REVIEWER,
		decisions,
		briefMaxLength: BRIEF_MAX,
		citesWithheldEvidence: async (_tx, lists) => lists.map(() => false),
		...extra,
	});
}

function ok(
	result: DecideOverviewRecommendationsResult,
): Extract<DecideOverviewRecommendationsResult, { status: "ok" }> {
	if (result.status !== "ok") {
		throw new Error(`expected ok, got ${JSON.stringify(result)}`);
	}
	return result;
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

describe.skipIf(!hasReachableDatabaseUrl())(
	"Deciding Overview recommendations (real Postgres, Fizzy #2188)",
	() => {
		beforeAll(async () => {
			const now = new Date();
			for (const [userId, name] of [
				[OWNER, "Example Owner"],
				[REVIEWER, "Example Reviewer"],
			] as const) {
				await db.user.create({
					data: {
						id: userId,
						name,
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

		afterAll(async () => {
			await db.project.deleteMany({ where: { id: { in: projectIds } } });
			await db.organization.deleteMany({
				where: { id: { in: [ORG_A, ORG_B] } },
			});
			await db.user.deleteMany({
				where: { id: { in: [OWNER, REVIEWER] } },
			});
		});

		// -------------------------------------------------------------------
		// Compare-and-set
		// -------------------------------------------------------------------

		it("decides inside one transaction with a conditional update on PENDING, project and organization (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [added] = await produce(projectId, [
				addition("techStack", "Redis"),
			]);

			const recording = recordTransactions();
			let result: ReturnType<typeof ok>;
			try {
				result = ok(
					await decide(projectId, [
						{
							recommendationId: added as string,
							decision: "ACCEPT",
						},
					]),
				);
			} finally {
				recording.stop();
			}
			expect(result.results[0]?.outcome).toBe("APPLIED");
			expect(recording.transactions).toBe(1);
			const updateWheres = recording.updateWheres;
			expect(updateWheres).toContainEqual({
				id: added,
				projectId,
				organizationId: ORG_A,
				status: "PENDING",
			});
		});

		it("refuses an accept as outdated when the target item's revision moved, and writes nothing (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["Postgres"] });
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const [flag] = await produce(projectId, [
				staleFlag(postgres, "Postgres 17"),
			]);
			// A writer outside the item path moved the revision without
			// outdating the recommendation.
			await db.projectOverviewItem.update({
				where: { id: postgres.id },
				data: { revision: { increment: 1 } },
			});

			const result = ok(
				await decide(projectId, [
					{ recommendationId: flag as string, decision: "ACCEPT" },
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: flag,
					outcome: "OUTDATED",
					statusReason: "ITEM_CHANGED",
				},
			]);
			expect((await recommendationOf(flag as string)).status).toBe(
				"OUTDATED",
			);
			expect((await columnsOf(projectId)).techStack).toEqual([
				"Postgres",
			]);
			expect(
				(await itemFor(projectId, "techStack", "Postgres")).revision,
			).toBe(postgres.revision + 1);
		});

		it("an accept after an outside write to the same item is outdated and the outside entries remain; an append alone lets it apply (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				techStack: ["React", "Postgres"],
			});
			const react = await itemFor(projectId, "techStack", "React");
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const [reactUpdate, postgresFlag] = await produce(projectId, [
				update(react, "React 19"),
				staleFlag(postgres, "Postgres 17"),
			]);

			// An outside write replaces "Postgres" and appends "Redis".
			await db.project.update({
				where: { id: projectId },
				data: { techStack: ["React", "Postgres 16", "Redis"] },
			});

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: postgresFlag as string,
						decision: "ACCEPT",
					},
					{
						recommendationId: reactUpdate as string,
						decision: "ACCEPT",
					},
				]),
			);

			expect(result.results[0]).toMatchObject({
				recommendationId: postgresFlag,
				outcome: "OUTDATED",
			});
			// The untouched item's update still applies over the appended list.
			expect(result.results[1]).toMatchObject({
				recommendationId: reactUpdate,
				outcome: "APPLIED",
			});
			expect((await columnsOf(projectId)).techStack).toEqual([
				"React 19",
				"Postgres 16",
				"Redis",
			]);
		});

		it("two simultaneous accepts of one addition create one item and one column write; the second is told who decided (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [added] = await produce(projectId, [
				addition("techStack", "Redis"),
			]);
			const request = [
				{
					recommendationId: added as string,
					decision: "ACCEPT" as const,
				},
			];

			const [first, second] = await Promise.all([
				decide(projectId, request, { decidedById: REVIEWER }),
				decide(projectId, request, { decidedById: OWNER }),
			]);

			const outcomes = [ok(first), ok(second)];
			const applied = outcomes.find(
				(result) => result.results[0]?.outcome === "APPLIED",
			);
			const refused = outcomes.find(
				(result) => result.results[0]?.outcome === "ALREADY_DECIDED",
			);
			expect(applied?.columnsWritten).toEqual(["techStack"]);
			expect(refused?.columnsWritten).toEqual([]);
			const winner = applied === outcomes[0] ? REVIEWER : OWNER;
			expect(refused?.results[0]).toEqual({
				recommendationId: added,
				outcome: "ALREADY_DECIDED",
				decision: "ACCEPT",
				decidedAt: expect.any(Date),
				decidedBy: {
					id: winner,
					name:
						winner === REVIEWER
							? "Example Reviewer"
							: "Example Owner",
				},
			});
			expect(
				(await itemsOf(projectId, "techStack")).map(
					(item) => item.label,
				),
			).toEqual(["React", "Redis"]);
			expect((await columnsOf(projectId)).techStack).toEqual([
				"React",
				"Redis",
			]);
		});

		// -------------------------------------------------------------------
		// The As Is rule
		// -------------------------------------------------------------------

		it("an As Is addition with no remaining evidence lands as To Be, with confirm as current as As Is, and with a live source as As Is (Fizzy #2188)", async () => {
			const projectId = await makeProject({ features: [] });
			const live = await db.projectContext.create({
				data: {
					projectId,
					type: "DOCUMENT",
					content: "Example notes.",
				},
			});
			const [gone, confirmed, supported] = await produce(projectId, [
				addition("featureSnapshot", "Export", {
					classification: "AS_IS",
					evidence: contextEvidence(id("deleted-source")),
				}),
				addition("featureSnapshot", "Import", {
					classification: "AS_IS",
					evidence: contextEvidence(id("deleted-source")),
				}),
				addition("featureSnapshot", "Search", {
					classification: "AS_IS",
					evidence: contextEvidence(live.id),
				}),
			]);

			const result = ok(
				await decide(projectId, [
					{ recommendationId: gone as string, decision: "ACCEPT" },
					{
						recommendationId: confirmed as string,
						decision: "ACCEPT",
						confirmAsCurrent: true,
					},
					{
						recommendationId: supported as string,
						decision: "ACCEPT",
					},
				]),
			);

			expect(result.results).toMatchObject([
				{
					outcome: "APPLIED",
					classification: "TO_BE",
					confirmedAsCurrent: false,
				},
				{
					outcome: "APPLIED",
					classification: "AS_IS",
					confirmedAsCurrent: true,
				},
				{
					outcome: "APPLIED",
					classification: "AS_IS",
					confirmedAsCurrent: false,
				},
			]);
			const items = await itemsOf(projectId, "featureSnapshot");
			expect(
				items.map((item) => [item.label, item.classification]),
			).toEqual([
				["Export", "TO_BE"],
				["Import", "AS_IS"],
				["Search", "AS_IS"],
			]);
		});

		it("lands a Tech Stack As Is addition as As Is only on live code evidence; a document or a generated document lands To Be (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: [] });
			const document = await db.projectContext.create({
				data: {
					projectId,
					type: "DOCUMENT",
					content: "Example notes.",
				},
			});
			const analysis = await db.atlasAnalysis.create({
				data: {
					projectId,
					userId: OWNER,
					provider: "GITHUB",
					repositoryUrl: "https://example.com/example/repo",
				},
			});
			const reference = (
				kind: OverviewEvidence[number]["kind"],
				sourceId: string,
			): OverviewEvidence => [
				{
					kind,
					sourceId,
					label: "Example",
					sourceUpdatedAt: OLD_SOURCE,
				},
			];
			const ids = await produce(projectId, [
				addition("techStack", "Kafka", {
					classification: "AS_IS",
					evidence: reference("CONTEXT_SOURCE", document.id),
				}),
				addition("techStack", "Go", {
					classification: "AS_IS",
					evidence: reference("CODE_MANIFEST", analysis.id),
				}),
				addition("techStack", "Rust", {
					classification: "AS_IS",
					evidence: reference("GENERATED_DOCUMENT", document.id),
				}),
			]);

			const result = ok(
				await decide(
					projectId,
					ids.map((recommendationId) => ({
						recommendationId,
						decision: "ACCEPT" as const,
					})),
				),
			);

			expect(
				result.results.map((entry) =>
					entry.outcome === "APPLIED"
						? entry.classification
						: entry.outcome,
				),
			).toEqual(["TO_BE", "AS_IS", "TO_BE"]);
		});

		it("a text flag accepted on an As Is goal re-checks As Is: no live qualifying source lands To Be, confirm as current or a live source keeps As Is, and other classifications stay (Fizzy #2188)", async () => {
			const projectId = await makeProject();
			const document = await db.projectContext.create({
				data: {
					projectId,
					type: "DOCUMENT",
					content: "Example notes.",
				},
			});
			const goals = [
				["Run in one region", "AS_IS"],
				["Serve two regions", "AS_IS"],
				["Release every week", "AS_IS"],
				["Reach 100 teams", "TO_BE"],
				["Keep costs low", "NONE"],
				["Ship to the EU", "AS_IS"],
				["Offer a public API", "AS_IS"],
			] as const;
			for (const [label, classification] of goals) {
				expect(
					(
						await addOverviewItem({
							projectId,
							section: "goals",
							label,
							classification,
						})
					).status,
				).toBe("ok");
			}
			// Read after every add, so each flag's base is the current revision.
			const generatedOnly = await itemFor(
				projectId,
				"goals",
				"Run in one region",
			);
			const confirmed = await itemFor(
				projectId,
				"goals",
				"Serve two regions",
			);
			const supported = await itemFor(
				projectId,
				"goals",
				"Release every week",
			);
			const toBe = await itemFor(projectId, "goals", "Reach 100 teams");
			const unclassified = await itemFor(
				projectId,
				"goals",
				"Keep costs low",
			);
			const sameText = await itemFor(
				projectId,
				"goals",
				"Ship to the EU",
			);
			const editedText = await itemFor(
				projectId,
				"goals",
				"Offer a public API",
			);
			const generated: OverviewEvidence = [
				{
					kind: "GENERATED_DOCUMENT",
					sourceId: document.id,
					label: "Example generated document",
					sourceUpdatedAt: OLD_SOURCE,
				},
			];
			const ids = await produce(projectId, [
				staleFlag(
					generatedOnly,
					"Run in three regions by next year",
					generated,
				),
				staleFlag(confirmed, "Serve three regions", generated),
				staleFlag(
					supported,
					"Release every two weeks",
					contextEvidence(document.id),
				),
				staleFlag(toBe, "Reach 200 teams", generated),
				staleFlag(unclassified, "Keep costs under budget", generated),
				staleFlag(sameText, "Ship to all of Europe", generated),
				staleFlag(editedText, "Offer a public REST API", generated),
			]);

			const result = ok(
				await decide(projectId, [
					{ recommendationId: ids[0] as string, decision: "ACCEPT" },
					{
						recommendationId: ids[1] as string,
						decision: "ACCEPT",
						confirmAsCurrent: true,
					},
					{ recommendationId: ids[2] as string, decision: "ACCEPT" },
					// Confirmation never decides a target that is not As Is.
					{
						recommendationId: ids[3] as string,
						decision: "ACCEPT",
						confirmAsCurrent: true,
					},
					{ recommendationId: ids[4] as string, decision: "ACCEPT" },
					// The same text in another case changes nothing to re-check.
					{
						recommendationId: ids[5] as string,
						decision: "ACCEPT",
						editedValue: { field: "text", value: "ship to the EU" },
					},
					// An edited new text is re-checked like a suggestion.
					{
						recommendationId: ids[6] as string,
						decision: "ACCEPT",
						editedValue: {
							field: "text",
							value: "Offer a partner API",
						},
					},
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: ids[0],
					outcome: "APPLIED",
					section: "goals",
					itemId: generatedOnly.id,
					classification: "TO_BE",
					confirmedAsCurrent: false,
					edited: false,
				},
				{
					recommendationId: ids[1],
					outcome: "APPLIED",
					section: "goals",
					itemId: confirmed.id,
					classification: "AS_IS",
					confirmedAsCurrent: true,
					edited: false,
				},
				{
					recommendationId: ids[2],
					outcome: "APPLIED",
					section: "goals",
					itemId: supported.id,
					classification: "AS_IS",
					confirmedAsCurrent: false,
					edited: false,
				},
				{
					recommendationId: ids[3],
					outcome: "APPLIED",
					section: "goals",
					itemId: toBe.id,
					classification: "TO_BE",
					confirmedAsCurrent: false,
					edited: false,
				},
				{
					recommendationId: ids[4],
					outcome: "APPLIED",
					section: "goals",
					itemId: unclassified.id,
					classification: "NONE",
					confirmedAsCurrent: false,
					edited: false,
				},
				{
					recommendationId: ids[5],
					outcome: "APPLIED",
					section: "goals",
					itemId: sameText.id,
					classification: "AS_IS",
					confirmedAsCurrent: false,
					edited: true,
				},
				{
					recommendationId: ids[6],
					outcome: "APPLIED",
					section: "goals",
					itemId: editedText.id,
					classification: "TO_BE",
					confirmedAsCurrent: false,
					edited: true,
				},
			]);
			expect(
				(await itemsOf(projectId, "goals")).map((item) => [
					item.id,
					item.label,
					item.classification,
					item.revision,
				]),
			).toEqual([
				[
					generatedOnly.id,
					"Run in three regions by next year",
					"TO_BE",
					generatedOnly.revision + 1,
				],
				[
					confirmed.id,
					"Serve three regions",
					"AS_IS",
					confirmed.revision + 1,
				],
				[
					supported.id,
					"Release every two weeks",
					"AS_IS",
					supported.revision + 1,
				],
				[toBe.id, "Reach 200 teams", "TO_BE", toBe.revision + 1],
				[
					unclassified.id,
					"Keep costs under budget",
					"NONE",
					unclassified.revision + 1,
				],
				[sameText.id, "ship to the EU", "AS_IS", sameText.revision + 1],
				[
					editedText.id,
					"Offer a partner API",
					"TO_BE",
					editedText.revision + 1,
				],
			]);
			for (const recommendationId of ids) {
				expect(await recommendationOf(recommendationId)).toMatchObject({
					status: "DECIDED",
					decision: "ACCEPT",
				});
			}
			expect(result.columnsWritten).toEqual(["goals"]);
		});

		it("a text flag accepted on an As Is Tech Stack entry keeps As Is only on live code evidence; a document alone lands To Be (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: [] });
			const document = await db.projectContext.create({
				data: {
					projectId,
					type: "DOCUMENT",
					content: "Example notes.",
				},
			});
			const analysis = await db.atlasAnalysis.create({
				data: {
					projectId,
					userId: OWNER,
					provider: "GITHUB",
					repositoryUrl: "https://example.com/example/repo",
				},
			});
			for (const label of ["Kafka", "Go"]) {
				expect(
					(
						await addOverviewItem({
							projectId,
							section: "techStack",
							label,
							classification: "AS_IS",
						})
					).status,
				).toBe("ok");
			}
			const kafka = await itemFor(projectId, "techStack", "Kafka");
			const go = await itemFor(projectId, "techStack", "Go");
			const [documentOnly, code] = await produce(projectId, [
				staleFlag(kafka, "Kafka 4", contextEvidence(document.id)),
				staleFlag(go, "Go 1.24", [
					{
						kind: "CODE_MANIFEST",
						sourceId: analysis.id,
						label: "Example manifest",
						sourceUpdatedAt: OLD_SOURCE,
					},
				]),
			]);

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: documentOnly as string,
						decision: "ACCEPT",
					},
					{ recommendationId: code as string, decision: "ACCEPT" },
				]),
			);

			expect(result.results).toMatchObject([
				{
					outcome: "APPLIED",
					itemId: kafka.id,
					classification: "TO_BE",
					confirmedAsCurrent: false,
				},
				{
					outcome: "APPLIED",
					itemId: go.id,
					classification: "AS_IS",
					confirmedAsCurrent: false,
				},
			]);
			expect(
				(await itemsOf(projectId, "techStack")).map((item) => [
					item.label,
					item.classification,
					item.revision,
				]),
			).toEqual([
				["Kafka 4", "TO_BE", kafka.revision + 1],
				["Go 1.24", "AS_IS", go.revision + 1],
			]);
			expect((await columnsOf(projectId)).techStack).toEqual([
				"Kafka 4",
				"Go 1.24",
			]);
		});

		// -------------------------------------------------------------------
		// Updates and flags on goals
		// -------------------------------------------------------------------

		it("splits a goal into several by an edited multi-item update, keeping the order of the goals after it (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				goals: "Ship the pilot and grow",
			});
			// A legacy column is one goal; a second one is added by hand.
			expect(
				(
					await addOverviewItem({
						projectId,
						section: "goals",
						label: "Keep costs low",
					})
				).status,
			).toBe("ok");
			const goal = await itemFor(
				projectId,
				"goals",
				"Ship the pilot and grow",
			);
			const split: OverviewRefreshRecommendation = {
				...update(goal, "unused"),
				proposedValue: {
					kind: "UPDATE_ITEM",
					items: [
						{
							label: "Ship the pilot",
							classification: "TO_BE",
							horizon: "SHORT_TERM",
						},
						{
							label: "Grow to 100 teams",
							classification: "TO_BE",
							horizon: "LONG_TERM",
						},
					],
				},
			};
			const [splitId] = await produce(projectId, [split]);

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: splitId as string,
						decision: "ACCEPT",
						editedValue: {
							field: "labels",
							value: ["Ship the pilot", "Grow to 200 teams"],
						},
					},
				]),
			);

			expect(result.results[0]).toMatchObject({
				outcome: "APPLIED",
				itemId: goal.id,
				edited: true,
			});
			expect(
				(await itemsOf(projectId, "goals")).map((item) => [
					item.label,
					item.position,
					item.horizon,
					item.origin,
				]),
			).toEqual([
				["Ship the pilot", 0, "SHORT_TERM", "RECOMMENDATION"],
				["Grow to 200 teams", 1, "LONG_TERM", "RECOMMENDATION"],
				["Keep costs low", 2, "UNSPECIFIED", "PERSON"],
			]);
			expect((await columnsOf(projectId)).goals).toBe(
				"Ship the pilot\n\nGrow to 200 teams\n\nKeep costs low",
			);
		});

		it("resolves a horizon flag and a classification flag on the item only, and removes an item an update targets (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				goals: "Ship the pilot",
				techStack: ["Vue"],
			});
			expect(
				(
					await addOverviewItem({
						projectId,
						section: "goals",
						label: "Keep costs low",
					})
				).status,
			).toBe("ok");
			const pilot = await itemFor(projectId, "goals", "Ship the pilot");
			const costs = await itemFor(projectId, "goals", "Keep costs low");
			const vue = await itemFor(projectId, "techStack", "Vue");
			const flagOn = (
				item: ItemLike,
				conflictSubject: "HORIZON" | "CLASSIFICATION",
				suggestedValue: string,
			): OverviewRefreshRecommendation => {
				const base = staleFlag(item);
				return {
					...base,
					flagDetail: {
						flagType: "CONFLICTING",
						conflictSubject,
						suggestedValue,
					} as OverviewRefreshRecommendation["flagDetail"],
					identityKey: overviewIdentityKey({
						section: "goals",
						kind: "FLAG_ITEM",
						itemId: item.id,
						revision: item.revision,
						flagType: "CONFLICTING",
						conflictSubject,
					}),
				};
			};
			const [horizon, classification, vueUpdate] = await produce(
				projectId,
				[
					flagOn(pilot, "HORIZON", "LONG_TERM"),
					flagOn(costs, "CLASSIFICATION", "AS_IS"),
					update(vue, "Vue 3"),
				],
			);
			const goalsBefore = (await columnsOf(projectId)).goals;

			const result = ok(
				await decide(projectId, [
					{ recommendationId: horizon as string, decision: "ACCEPT" },
					{
						recommendationId: classification as string,
						decision: "ACCEPT",
					},
					{
						recommendationId: vueUpdate as string,
						decision: "REMOVE",
					},
				]),
			);

			expect(result.results).toMatchObject([
				{ outcome: "APPLIED", itemId: pilot.id },
				// No live evidence: the As Is suggestion lands To Be.
				{
					outcome: "APPLIED",
					itemId: costs.id,
					classification: "TO_BE",
				},
				{ outcome: "REMOVED", itemId: vue.id },
			]);
			expect(
				await itemFor(projectId, "goals", "Ship the pilot"),
			).toMatchObject({
				horizon: "LONG_TERM",
				revision: pilot.revision + 1,
			});
			expect(
				await itemFor(projectId, "goals", "Keep costs low"),
			).toMatchObject({
				classification: "TO_BE",
				revision: costs.revision + 1,
			});
			const columns = await columnsOf(projectId);
			expect(columns.goals).toBe(goalsBefore);
			expect(columns.techStack).toEqual([]);
			expect(result.columnsWritten).toEqual(["techStack"]);
		});

		it("removes the item an update targets when the update is decided REMOVE, deleting its row and leaving the section's other items (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				techStack: ["Vue", "Postgres"],
			});
			const vue = await itemFor(projectId, "techStack", "Vue");
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const [vueUpdate] = await produce(projectId, [
				update(vue, "Vue 3"),
			]);

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: vueUpdate as string,
						decision: "REMOVE",
					},
				]),
			);

			expect(result.results).toMatchObject([
				{
					recommendationId: vueUpdate,
					outcome: "REMOVED",
					itemId: vue.id,
				},
			]);
			expect(
				await db.projectOverviewItem.count({ where: { id: vue.id } }),
			).toBe(0);
			expect(
				await itemFor(projectId, "techStack", "Postgres"),
			).toMatchObject({ id: postgres.id, revision: postgres.revision });
			expect(
				await db.projectOverviewRecommendation.findUniqueOrThrow({
					where: { id: vueUpdate as string },
				}),
			).toMatchObject({ status: "DECIDED", decision: "REMOVE" });
			expect((await columnsOf(projectId)).techStack).toEqual([
				"Postgres",
			]);
		});

		// -------------------------------------------------------------------
		// Keep, remove, reject
		// -------------------------------------------------------------------

		it("keeping a Stale flag leaves the column and the item untouched and suppresses the flag in the next refresh (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["Postgres"] });
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const [flag] = await produce(projectId, [
				staleFlag(postgres, "Postgres 17"),
			]);
			const before = await columnsOf(projectId);

			const result = ok(
				await decide(projectId, [
					{ recommendationId: flag as string, decision: "KEEP" },
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: flag,
					outcome: "KEPT",
					section: "techStack",
				},
			]);
			expect(result.columnsWritten).toEqual([]);
			expect(await columnsOf(projectId)).toEqual(before);
			const after = await itemFor(projectId, "techStack", "Postgres");
			expect(after.revision).toBe(postgres.revision);
			expect(await recommendationOf(flag as string)).toMatchObject({
				status: "DECIDED",
				decision: "KEEP",
				decidedById: REVIEWER,
				decisionActorType: "PERSON",
				decidedAt: expect.any(Date),
			});

			// The next refresh raises the same flag from an unchanged source.
			const claimed = await claimOverviewRefreshRun({
				projectId,
				startedById: OWNER,
				workflowId: `overview-refresh-${projectId}`,
			});
			if (claimed.status !== "ok") {
				throw new Error("expected a claim");
			}
			const completion = await completeOverviewRefreshRun({
				runId: claimed.run.id,
				projectId,
				organizationId: ORG_A,
				result: {
					sectionOutcomes: {
						brief: { outcome: "DETERMINED" },
						goals: { outcome: "DETERMINED" },
						featureSnapshot: { outcome: "DETERMINED" },
						techStack: { outcome: "DETERMINED" },
						projectTypes: { outcome: "DETERMINED" },
					},
					sourceCategories: ["CONTEXT_SOURCE"],
					recommendations: [staleFlag(after, "Postgres 17")],
					verdicts: [],
				},
			});
			expect(completion).toMatchObject({
				status: "completed",
				suppressed: 1,
				inserted: 0,
			});
		});

		it("removes a flagged item and rewrites the column; a rejection deletes nothing (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				techStack: ["React", "Postgres", "Redis"],
			});
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const redis = await itemFor(projectId, "techStack", "Redis");
			const [removeFlag, rejectFlag] = await produce(projectId, [
				staleFlag(postgres, "Postgres 17"),
				staleFlag(redis),
			]);

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: removeFlag as string,
						decision: "REMOVE",
					},
					{
						recommendationId: rejectFlag as string,
						decision: "REJECT",
					},
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: removeFlag,
					outcome: "REMOVED",
					section: "techStack",
					itemId: postgres.id,
				},
				{
					recommendationId: rejectFlag,
					outcome: "REJECTED",
					section: "techStack",
				},
			]);
			expect((await columnsOf(projectId)).techStack).toEqual([
				"React",
				"Redis",
			]);
			expect(
				(await itemsOf(projectId, "techStack")).map((item) => [
					item.label,
					item.position,
				]),
			).toEqual([
				["React", 0],
				["Redis", 1],
			]);
			expect(await recommendationOf(rejectFlag as string)).toMatchObject({
				status: "DECIDED",
				decision: "REJECT",
			});
			expect(
				(await itemFor(projectId, "techStack", "Redis")).revision,
			).toBe(redis.revision);
		});

		it("refuses to apply or remove a recommendation citing evidence the decider may not open, and lets them reject it or keep the flag (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				techStack: ["React", "Postgres"],
			});
			const react = await itemFor(projectId, "techStack", "React");
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const hidden = contextEvidence("ctx-hidden");
			const [addHidden, flagHidden, flagKept, rejectHidden] =
				await produce(projectId, [
					addition("techStack", "Redis", { evidence: hidden }),
					staleFlag(postgres, "Postgres 17", hidden),
					staleFlag(react, undefined, hidden),
					addition("techStack", "Kafka", { evidence: hidden }),
				]);
			const asked: string[][] = [];

			const result = ok(
				await decide(
					projectId,
					[
						{
							recommendationId: addHidden as string,
							decision: "ACCEPT",
						},
						{
							recommendationId: flagHidden as string,
							decision: "REMOVE",
						},
						{
							recommendationId: flagKept as string,
							decision: "KEEP",
						},
						{
							recommendationId: rejectHidden as string,
							decision: "REJECT",
						},
					],
					{
						citesWithheldEvidence: async (_tx, lists) => {
							asked.push(
								...lists.map((list) =>
									list.map((ref) => ref.sourceId),
								),
							);
							return lists.map((list) =>
								list.some(
									(ref) => ref.sourceId === "ctx-hidden",
								),
							);
						},
					},
				),
			);

			expect(result.results).toEqual([
				{
					recommendationId: addHidden,
					outcome: "INVALID",
					reason: "evidence_restricted",
				},
				{
					recommendationId: flagHidden,
					outcome: "INVALID",
					reason: "evidence_restricted",
				},
				{
					recommendationId: flagKept,
					outcome: "KEPT",
					section: "techStack",
				},
				{
					recommendationId: rejectHidden,
					outcome: "REJECTED",
					section: "techStack",
				},
			]);
			// Asked once, about the stored evidence of each pending row.
			expect(asked).toHaveLength(4);
			expect(asked.every((ids) => ids.includes("ctx-hidden"))).toBe(true);
			// Nothing applied or removed: the column and the items stand.
			expect((await columnsOf(projectId)).techStack).toEqual([
				"React",
				"Postgres",
			]);
			expect(await recommendationOf(addHidden as string)).toMatchObject({
				status: "PENDING",
			});
			expect(await recommendationOf(flagHidden as string)).toMatchObject({
				status: "PENDING",
			});
			expect(result.columnsWritten).toEqual([]);
		});

		it("asks the withholding rule under the project lock, through the locked transaction (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [addRedis] = await produce(projectId, [
				addition("techStack", "Redis", {
					evidence: contextEvidence("ctx-hidden"),
				}),
			]);
			const request = [
				{
					recommendationId: addRedis as string,
					decision: "ACCEPT" as const,
				},
			];
			let competing: unknown;

			const result = ok(
				await decide(projectId, request, {
					citesWithheldEvidence: async (tx, lists) => {
						// Another decide waits on the lock this call holds.
						competing = await decideOverviewRecommendations(
							{
								projectId,
								decidedById: REVIEWER,
								decisions: request,
								citesWithheldEvidence: async (_tx, inner) =>
									inner.map(() => false),
								briefMaxLength: BRIEF_MAX,
							},
							{ lockTimeoutMs: 200 },
						);
						// Parallel reads through the locked transaction, as the
						// API's resolver does, see the row as it is now.
						const [rows] = await Promise.all([
							tx.projectOverviewRecommendation.findMany({
								where: { id: addRedis as string },
								select: { evidence: true },
							}),
							tx.project.findFirst({
								where: { id: projectId },
								select: { id: true },
							}),
						]);
						expect(rows).toHaveLength(1);
						return lists.map((evidence) =>
							evidence.some(
								(reference) =>
									reference.sourceId === "ctx-hidden",
							),
						);
					},
				}),
			);

			expect(competing).toEqual({ status: "busy" });
			expect(result.results).toEqual([
				{
					recommendationId: addRedis,
					outcome: "INVALID",
					reason: "evidence_restricted",
				},
			]);
			expect((await columnsOf(projectId)).techStack).toEqual(["React"]);
		});

		it("accepting a To Be addition writes the item with its provenance and the legacy column (Fizzy #2188)", async () => {
			const projectId = await makeProject({ goals: "Ship the pilot" });
			const [added] = await produce(projectId, [
				addition("goals", "Reach 100 teams"),
			]);

			const result = ok(
				await decide(projectId, [
					{ recommendationId: added as string, decision: "ACCEPT" },
				]),
			);

			expect(result.columnsWritten).toEqual(["goals"]);
			expect((await columnsOf(projectId)).goals).toBe(
				"Ship the pilot\n\nReach 100 teams",
			);
			const goal = await itemFor(projectId, "goals", "Reach 100 teams");
			expect(goal).toMatchObject({
				classification: "TO_BE",
				horizon: "UNSPECIFIED",
				origin: "RECOMMENDATION",
				sourceRecommendationId: added,
				rationale: "Seen in the sources.",
				confidence: 0.8,
				organizationId: ORG_A,
			});
			expect(goal.evidence).toEqual(contextEvidence("ctx-add"));
		});

		// -------------------------------------------------------------------
		// Mixed calls
		// -------------------------------------------------------------------

		it("five ids with one outdated and one flag sent as accept: three apply in one transaction and all five outcomes are listed (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				description: "An example brief.",
				goals: "Ship the pilot",
				techStack: ["React", "Postgres"],
			});
			const react = await itemFor(projectId, "techStack", "React");
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const goal = await itemFor(projectId, "goals", "Ship the pilot");
			const ids = await produce(projectId, [
				addition("techStack", "Redis"),
				update(react, "React 19"),
				staleFlag(postgres, "Postgres 17"),
				staleFlag(goal),
				briefReplacement(
					"An example brief.",
					"A fuller example brief.",
				),
			]);
			// Another writer changes the Brief: its recommendation is outdated.
			await db.project.update({
				where: { id: projectId },
				data: { description: "Another writer's brief." },
			});
			const recording = recordTransactions();

			let result: ReturnType<typeof ok>;
			try {
				result = ok(
					await decide(
						projectId,
						ids.map((recommendationId) => ({
							recommendationId,
							decision: "ACCEPT" as const,
						})),
					),
				);
			} finally {
				recording.stop();
			}
			expect(recording.transactions).toBe(1);

			expect(result.results.map((entry) => entry.outcome)).toEqual([
				"APPLIED",
				"APPLIED",
				"APPLIED",
				"INVALID",
				"OUTDATED",
			]);
			expect(result.results[3]).toEqual({
				recommendationId: ids[3],
				outcome: "INVALID",
				reason: "flag_needs_resolution",
			});
			expect(result.results[4]).toMatchObject({
				statusReason: "BRIEF_CHANGED",
			});
			const columns = await columnsOf(projectId);
			expect(columns.techStack).toEqual([
				"React 19",
				"Postgres 17",
				"Redis",
			]);
			expect(columns.description).toBe("Another writer's brief.");
			expect(result.columnsWritten).toEqual(["techStack"]);
			expect((await recommendationOf(ids[3] as string)).status).toBe(
				"PENDING",
			);
		});

		it('an undecided addition "Postgres" after a person added "postgres" by hand is outdated and creates no second item (Fizzy #2188)', async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [added] = await produce(projectId, [
				addition("techStack", "Postgres"),
			]);
			const handAdded = await addOverviewItem({
				projectId,
				section: "techStack",
				label: "postgres",
			});
			expect(handAdded.status).toBe("ok");

			const result = ok(
				await decide(projectId, [
					{ recommendationId: added as string, decision: "ACCEPT" },
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: added,
					outcome: "OUTDATED",
					statusReason: "ITEM_ALREADY_EXISTS",
				},
			]);
			expect(
				(await itemsOf(projectId, "techStack")).map(
					(item) => item.label,
				),
			).toEqual(["React", "postgres"]);
			expect((await columnsOf(projectId)).techStack).toEqual([
				"React",
				"postgres",
			]);
		});

		it("ids from an earlier render after a later run superseded one: the superseded id is reported and nothing of the later run is touched (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["Postgres"] });
			const postgres = await itemFor(projectId, "techStack", "Postgres");
			const [earlier] = await produce(projectId, [
				staleFlag(postgres, "Postgres 17"),
			]);
			// The later run reaches another verdict: an update, not a flag.
			const [later] = await produce(
				projectId,
				[update(postgres, "PostgreSQL")],
				[verdict(postgres, signatureOf("UPDATE_ITEM", "postgresql"))],
			);
			expect((await recommendationOf(earlier as string)).status).toBe(
				"SUPERSEDED",
			);

			const result = ok(
				await decide(projectId, [
					{ recommendationId: earlier as string, decision: "ACCEPT" },
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: earlier,
					outcome: "SUPERSEDED",
					statusReason: "SUPERSEDED_BY_NEW_VERDICT",
				},
			]);
			expect((await recommendationOf(later as string)).status).toBe(
				"PENDING",
			);
			const item = await itemFor(projectId, "techStack", "Postgres");
			expect(item.revision).toBe(postgres.revision);
			expect((await columnsOf(projectId)).techStack).toEqual([
				"Postgres",
			]);
		});

		it("refuses an edited label over the bound as invalid and leaves the recommendation pending (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [added] = await produce(projectId, [
				addition("techStack", "Redis"),
			]);

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: added as string,
						decision: "ACCEPT",
						editedValue: { field: "text", value: "R".repeat(501) },
					},
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: added,
					outcome: "INVALID",
					reason: "label_too_long",
				},
			]);
			expect((await recommendationOf(added as string)).status).toBe(
				"PENDING",
			);
			expect((await itemsOf(projectId, "techStack")).length).toBe(1);
		});

		it("applies an edited value and marks the decision edited (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [added] = await produce(projectId, [
				addition("techStack", "Redis"),
			]);

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: added as string,
						decision: "ACCEPT",
						editedValue: { field: "text", value: "Redis 7" },
					},
				]),
			);

			expect(result.results[0]).toMatchObject({
				outcome: "APPLIED",
				edited: true,
			});
			expect((await recommendationOf(added as string)).edited).toBe(true);
			expect((await columnsOf(projectId)).techStack).toEqual([
				"React",
				"Redis 7",
			]);
		});

		// -------------------------------------------------------------------
		// The Brief
		// -------------------------------------------------------------------

		it("refuses a Brief accept after another writer changed the description, and applies one after a whitespace-only save (Fizzy #2188)", async () => {
			const changed = await makeProject({
				description: "An example brief.",
			});
			const [outdated] = await produce(changed, [
				briefReplacement(
					"An example brief.",
					"A fuller example brief.",
				),
			]);
			await db.project.update({
				where: { id: changed },
				data: { description: "A different brief." },
			});
			expect(
				ok(
					await decide(changed, [
						{
							recommendationId: outdated as string,
							decision: "ACCEPT",
						},
					]),
				).results,
			).toEqual([
				{
					recommendationId: outdated,
					outcome: "OUTDATED",
					statusReason: "BRIEF_CHANGED",
				},
			]);
			expect((await columnsOf(changed)).description).toBe(
				"A different brief.",
			);

			const spaced = await makeProject({
				description: "An example brief.",
			});
			const [applies] = await produce(spaced, [
				briefReplacement(
					"An example brief.",
					"A fuller example brief.",
				),
			]);
			await db.project.update({
				where: { id: spaced },
				data: { description: "  An example brief.\n" },
			});
			const result = ok(
				await decide(spaced, [
					{ recommendationId: applies as string, decision: "ACCEPT" },
				]),
			);
			expect(result.results[0]).toMatchObject({
				outcome: "APPLIED",
				section: "brief",
			});
			expect(result.briefWritten).toBe(true);
			expect((await columnsOf(spaced)).description).toBe(
				"A fuller example brief.",
			);
		});

		it("repository import overwriting an accepted Brief: the import's text stands and a Brief recommendation computed before it is outdated (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				description: "An example brief.",
			});
			const [first] = await produce(projectId, [
				briefReplacement("An example brief.", "The accepted brief."),
			]);
			expect(
				ok(
					await decide(projectId, [
						{
							recommendationId: first as string,
							decision: "ACCEPT",
						},
					]),
				).results[0]?.outcome,
			).toBe("APPLIED");
			const [second] = await produce(projectId, [
				briefReplacement("The accepted brief.", "A later brief."),
			]);
			// The import writes the description directly, as its apply step does.
			await db.project.update({
				where: { id: projectId },
				data: { description: "The imported brief." },
			});

			const result = ok(
				await decide(projectId, [
					{ recommendationId: second as string, decision: "ACCEPT" },
				]),
			);

			expect(result.results[0]).toMatchObject({
				outcome: "OUTDATED",
				statusReason: "BRIEF_CHANGED",
			});
			expect((await columnsOf(projectId)).description).toBe(
				"The imported brief.",
			);
		});

		it("refuses a Brief over the bound as invalid (Fizzy #2188)", async () => {
			const projectId = await makeProject({
				description: "An example brief.",
			});
			const [brief] = await produce(projectId, [
				briefReplacement(
					"An example brief.",
					"A fuller example brief.",
				),
			]);

			const result = ok(
				await decide(projectId, [
					{
						recommendationId: brief as string,
						decision: "ACCEPT",
						editedValue: {
							field: "text",
							value: "x".repeat(BRIEF_MAX + 1),
						},
					},
				]),
			);

			expect(result.results[0]).toMatchObject({
				outcome: "INVALID",
				reason: "brief_too_long",
			});
			expect((await recommendationOf(brief as string)).status).toBe(
				"PENDING",
			);
		});

		// -------------------------------------------------------------------
		// Ids, tenancy, project refusals
		// -------------------------------------------------------------------

		it("answers another project's id and an unknown id alike, and a duplicate id once (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const other = await makeProject({ techStack: ["Vue"] });
			const [foreign] = await produce(other, [
				addition("techStack", "Nuxt"),
			]);
			const [own] = await produce(projectId, [
				addition("techStack", "Redis"),
			]);

			const result = ok(
				await decide(projectId, [
					{ recommendationId: foreign as string, decision: "ACCEPT" },
					{ recommendationId: id("unknown"), decision: "ACCEPT" },
					{ recommendationId: own as string, decision: "REJECT" },
					{ recommendationId: own as string, decision: "ACCEPT" },
				]),
			);

			expect(result.results).toEqual([
				{
					recommendationId: foreign,
					outcome: "INVALID",
					reason: "not_found",
				},
				{
					recommendationId: id("unknown"),
					outcome: "INVALID",
					reason: "not_found",
				},
				{
					recommendationId: own,
					outcome: "REJECTED",
					section: "techStack",
				},
				{
					recommendationId: own,
					outcome: "INVALID",
					reason: "duplicate_id",
				},
			]);
			expect((await recommendationOf(foreign as string)).status).toBe(
				"PENDING",
			);
		});

		it("writes the item with the organization of the locked project row (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [added] = await produce(projectId, [
				addition("techStack", "Redis"),
			]);

			const result = ok(
				await decide(projectId, [
					{ recommendationId: added as string, decision: "ACCEPT" },
				]),
			);

			expect(result.organizationId).toBe(ORG_A);
			const redis = await itemFor(projectId, "techStack", "Redis");
			expect(redis.organizationId).toBe(ORG_A);
		});

		it("answers busy while another writer holds the project lock, and refuses a trashed project (Fizzy #2188)", async () => {
			const projectId = await makeProject({ techStack: ["React"] });
			const [added] = await produce(projectId, [
				addition("techStack", "Redis"),
			]);
			const request = [
				{
					recommendationId: added as string,
					decision: "ACCEPT" as const,
				},
			];

			const busy = await whileLocked(projectId, () =>
				decideOverviewRecommendations(
					{
						projectId,
						decidedById: REVIEWER,
						decisions: request,
						citesWithheldEvidence: async (_tx, lists) =>
							lists.map(() => false),
						briefMaxLength: BRIEF_MAX,
					},
					{ lockTimeoutMs: 200 },
				),
			);
			expect(busy).toEqual({ status: "busy" });

			await db.project.update({
				where: { id: projectId },
				data: { deletedAt: new Date() },
			});
			expect(await decide(projectId, request)).toEqual({
				status: "refused",
				reason: "trashed",
			});
			expect((await recommendationOf(added as string)).status).toBe(
				"PENDING",
			);
		});
	},
);
