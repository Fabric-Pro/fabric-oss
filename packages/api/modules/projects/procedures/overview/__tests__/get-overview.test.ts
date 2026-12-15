/**
 * `projects.overview.get` (Fizzy #2188): the stateful Project Overview.
 *
 * The rollout gate, the permission decision, the effective-permission
 * resolver, the in-memory merge of items and legacy columns and the evidence
 * resolver are the real ones, run over the world in `overview-harness.ts`;
 * the snapshot loader and every write query are mocks, so a read that wrote
 * anything would show up as a call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", async () =>
	(await import("./overview-harness")).databaseModule(),
);
vi.mock("../../../../../orpc/procedures", async () =>
	(await import("./overview-harness")).proceduresModule(),
);
vi.mock("../../../lib/roadmap-recommendations/availability", async () => ({
	isRoadmapRecommendationProviderAvailable: (
		await import("./overview-harness")
	).mocks.isRoadmapRecommendationProviderAvailable,
}));

import { Permissions, resolveProjectPermissions } from "@repo/permissions";
import { PROJECT_NOT_FOUND_MESSAGE } from "../../../../../orpc/middleware/project-visibility";
import { assertProjectPermission } from "../../../../../orpc/middleware/require-permission";
import {
	canDecideOverview,
	readOverview,
} from "../../../lib/overview/commands";
import { resolveOverviewEvidence } from "../../../lib/overview/evidence";
import type { OverviewView } from "../../../lib/overview/view-schema";
import { getOverviewProcedure } from "../get-overview";
import {
	call,
	completedRun,
	declaredPermission,
	evidenceQueries,
	item,
	mocks,
	ORG_A,
	ORG_GUEST,
	overviewRows,
	PROJECT_A,
	PROJECT_T,
	recommendation,
	refusal,
	resetMocks,
	resetWorld,
	USERS,
	usePermissionCheck,
	world,
	writeMocks,
} from "./overview-harness";

usePermissionCheck(assertProjectPermission);

function read(userId: string, projectId: string = PROJECT_A) {
	return call(
		getOverviewProcedure,
		{ projectId },
		userId,
	) as Promise<OverviewView>;
}

const EVIDENCE_AT = "2026-11-19T09:00:00.000Z";

/**
 * Project A with a persisted React item carrying an undecided Stale flag, and
 * an undecided addition of Redis, both citing evidence.
 */
function seedUndecided() {
	const react = item({
		section: "techStack",
		label: "React",
		position: 0,
		classification: "AS_IS",
	});
	const postgres = item({
		section: "techStack",
		label: "Postgres",
		position: 1,
	});
	world.contexts.set("ctx-arch", {
		projectId: PROJECT_A,
		type: "FILE",
		title: "Architecture notes",
	});
	// A code file the repository indexer stored as project context: code
	// evidence names that context row.
	world.contexts.set("ctx-code-cache", {
		projectId: PROJECT_A,
		type: "CODE_FILE",
		title: "src/cache.ts",
	});
	const flag = recommendation({
		targetItemId: react.id,
		targetLabelSnapshot: "React",
		evidence: [
			{
				kind: "CONTEXT_SOURCE",
				sourceId: "ctx-arch",
				label: "Architecture notes",
				sourceUpdatedAt: EVIDENCE_AT,
			},
		],
	});
	const addition = recommendation({
		kind: "ADD_ITEM",
		flagDetail: null,
		proposedValue: {
			kind: "ADD_ITEM",
			item: { label: "Redis", classification: "TO_BE" },
		},
		rationale: "The roadmap plans a cache.",
		evidence: [
			{
				kind: "CODE_FILE",
				sourceId: "ctx-code-cache",
				label: "src/cache.ts",
				sourceUpdatedAt: EVIDENCE_AT,
			},
		],
	});
	world.rows.set(
		PROJECT_A,
		overviewRows(PROJECT_A, {
			items: [react, postgres],
			pending: [flag, addition],
			runs: {
				lastCompleted: completedRun(),
				active: null,
				failedSinceLastCompleted: null,
			},
		}),
	);
	return { react, postgres, flag, addition };
}

beforeEach(() => {
	resetWorld();
	vi.clearAllMocks();
	resetMocks();
});

describe("projects.overview.get", () => {
	it("declares the project read gate projects.get uses", () => {
		expect(declaredPermission(getOverviewProcedure)).toBe("project:read");
	});

	it("reads a never-refreshed project with legacy content as Not classified items, with no run, and writes nothing", async () => {
		const view = await read(USERS.editor);

		expect(view.brief).toEqual({ text: "An example brief." });
		expect(view.sections.techStack.items).toEqual([
			expect.objectContaining({
				itemId: null,
				address: { section: "techStack", label: "React", ordinal: 0 },
				classification: "NONE",
				displayState: "NOT_CLASSIFIED",
				pendingFlags: [],
				revision: null,
			}),
			expect.objectContaining({
				itemId: null,
				label: "Postgres",
				displayState: "NOT_CLASSIFIED",
			}),
		]);
		expect(view.sections.goals.items).toEqual([
			expect.objectContaining({
				label: "Ship the pilot",
				horizon: "UNSPECIFIED",
				displayState: "NOT_CLASSIFIED",
			}),
		]);
		expect(view.lastCompletedRun).toBeNull();
		expect(view.activeRun).toBeNull();
		expect(view.failedRun).toBeNull();
		expect(view.sectionOutcomes).toBeNull();
		expect(view.undecidedCount).toBe(0);
		expect(view.refreshMode).toEqual({
			mode: "DO_BOTH",
			isDefault: true,
			canChange: false,
		});
		expect(view.aiProviderAvailable).toBe(true);
		for (const write of writeMocks()) {
			expect(write).not.toHaveBeenCalled();
		}
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("tells a project admin they may change the mode, and an Editor they may not", async () => {
		expect((await read(USERS.admin)).refreshMode.canChange).toBe(true);
		expect((await read(USERS.owner)).refreshMode.canChange).toBe(true);
		expect((await read(USERS.editor)).refreshMode.canChange).toBe(false);
	});

	it("reports the stored mode, and whether the organization has an AI provider", async () => {
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, { refreshMode: "RECOMMEND_TO_BE" }),
		);
		mocks.isRoadmapRecommendationProviderAvailable.mockResolvedValue(false);

		const view = await read(USERS.viewer);

		expect(view.refreshMode).toMatchObject({
			mode: "RECOMMEND_TO_BE",
			isDefault: false,
		});
		expect(view.aiProviderAvailable).toBe(false);
		expect(
			mocks.isRoadmapRecommendationProviderAvailable,
		).toHaveBeenCalledWith({ projectId: PROJECT_A, organizationId: ORG_A });
	});

	it("gives a decider the undecided recommendations with their content and evidence", async () => {
		const { react, flag, addition } = seedUndecided();

		const view = await read(USERS.editor);

		expect(view.canDecide).toBe(true);
		expect(view.undecidedCount).toBe(2);
		expect(view.sections.techStack.items[0]).toMatchObject({
			itemId: react.id,
			displayState: "STALE",
			pendingFlags: ["STALE"],
		});
		expect(view.sections.techStack.recommendedAdditions).toEqual([
			{
				recommendationId: addition.id,
				label: "Redis",
				displayState: "RECOMMENDED",
				proposedClassification: "TO_BE",
				proposedHorizon: null,
			},
		]);
		if (view.recommendations.access !== "decider") {
			throw new Error("expected the decider branch");
		}
		expect(view.recommendations.undecided).toEqual([
			expect.objectContaining({
				id: flag.id,
				targetLabel: "React",
				flagDetail: expect.objectContaining({
					suggestedValue: "Postgres 17",
				}),
				rationale: "The repository moved on.",
				evidence: [
					{
						kind: "CONTEXT_SOURCE",
						access: "open",
						sourceId: "ctx-arch",
						label: "Architecture notes",
						sourceUpdatedAt: EVIDENCE_AT,
						contextType: "FILE",
					},
				],
			}),
			expect.objectContaining({
				id: addition.id,
				proposedValue: {
					kind: "ADD_ITEM",
					item: { label: "Redis", classification: "TO_BE" },
				},
				// An Editor reads the repository.
				evidence: [
					expect.objectContaining({
						kind: "CODE_FILE",
						access: "open",
						label: "src/cache.ts",
					}),
				],
			}),
		]);
	});

	it("withholds the text of a recommendation written from a meeting the decider did not attend, and shows it to an attendee", async () => {
		const { flag: openFlag } = seedUndecided();
		world.contexts.set("ctx-call", {
			projectId: PROJECT_A,
			type: "MEETING_TRANSCRIPT",
			title: "Pricing call",
		});
		world.parlumeSessions.push({
			projectId: PROJECT_A,
			transcriptContextId: "ctx-call",
			attendeeUserIds: [USERS.admin],
		});
		const fromCall = {
			kind: "TRANSCRIPT",
			sourceId: "ctx-call",
			label: "Pricing call",
			sourceUpdatedAt: EVIDENCE_AT,
		} as const;
		const addition = recommendation({
			kind: "ADD_ITEM",
			flagDetail: null,
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Stripe Billing", classification: "TO_BE" },
			},
			rationale: "The call agreed to move billing to Stripe.",
			evidence: [fromCall],
		});
		const superseded = recommendation({
			status: "SUPERSEDED",
			statusReason: "Replaced after the pricing call.",
			flagDetail: {
				flagType: "STALE",
				conflictSubject: "TEXT",
				suggestedValue: "Paddle",
			},
			rationale: "The call dropped Paddle.",
			// One open source does not lift the restriction of another.
			evidence: [
				{
					kind: "CONTEXT_SOURCE",
					sourceId: "ctx-arch",
					label: "Architecture notes",
					sourceUpdatedAt: EVIDENCE_AT,
				},
				fromCall,
			],
		});
		const outdated = recommendation({
			status: "OUTDATED",
			statusReason: "The call moved invoicing to Chargebee.",
			rationale: "Invoices were discussed on the call.",
			evidence: [fromCall],
		});
		const rows = world.rows.get(PROJECT_A);
		if (!rows) {
			throw new Error("seeded rows expected");
		}
		world.rows.set(PROJECT_A, {
			...rows,
			pending: [...rows.pending, addition],
			recentlyClosed: [superseded, outdated],
		});

		const forEditor = await read(USERS.editor);

		expect(forEditor.undecidedCount).toBe(3);
		expect(
			forEditor.sections.techStack.recommendedAdditions.map(
				({ label }) => label,
			),
		).toEqual(["Redis"]);
		if (forEditor.recommendations.access !== "decider") {
			throw new Error("expected the decider branch");
		}
		const withheld = {
			proposedValue: null,
			flagDetail: null,
			rationale: null,
			statusReason: null,
			evidence: [{ kind: "TRANSCRIPT", access: "restricted" }],
		};
		expect(forEditor.recommendations.undecided).toEqual([
			expect.objectContaining({
				id: openFlag.id,
				rationale: "The repository moved on.",
			}),
			expect.anything(),
			expect.objectContaining({ id: addition.id, ...withheld }),
		]);
		expect(forEditor.recommendations.superseded).toEqual([
			expect.objectContaining({
				id: superseded.id,
				status: "SUPERSEDED",
				...withheld,
				evidence: [
					expect.objectContaining({
						kind: "CONTEXT_SOURCE",
						access: "open",
					}),
					{ kind: "TRANSCRIPT", access: "restricted" },
				],
			}),
		]);
		expect(forEditor.recommendations.outdated).toEqual([
			expect.objectContaining({
				id: outdated.id,
				status: "OUTDATED",
				...withheld,
			}),
		]);
		const wire = JSON.stringify(forEditor);
		for (const secret of [
			"Stripe Billing",
			"The call agreed to move billing to Stripe.",
			"Replaced after the pricing call.",
			"Paddle",
			"Chargebee",
			"Invoices were discussed on the call.",
			"Pricing call",
		]) {
			expect(wire).not.toContain(secret);
		}

		const forAttendee = await read(USERS.admin);

		if (forAttendee.recommendations.access !== "decider") {
			throw new Error("expected the decider branch");
		}
		expect(
			forAttendee.sections.techStack.recommendedAdditions.map(
				({ label }) => label,
			),
		).toEqual(["Redis", "Stripe Billing"]);
		expect(forAttendee.recommendations.undecided[2]).toMatchObject({
			id: addition.id,
			rationale: "The call agreed to move billing to Stripe.",
			evidence: [{ kind: "TRANSCRIPT", access: "open" }],
		});
		expect(forAttendee.recommendations.superseded[0]).toMatchObject({
			statusReason: "Replaced after the pricing call.",
		});
	});

	it("keeps withholding text written from a meeting after its transcript is deleted", async () => {
		world.parlumeSessions.push({
			projectId: PROJECT_A,
			transcriptContextId: "ctx-deleted-call",
			attendeeUserIds: [USERS.admin],
		});
		const addition = recommendation({
			kind: "ADD_ITEM",
			flagDetail: null,
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Stripe Billing", classification: "TO_BE" },
			},
			rationale: "The call agreed to move billing to Stripe.",
			evidence: [
				{
					kind: "TRANSCRIPT",
					sourceId: "ctx-deleted-call",
					label: "Pricing call",
					sourceUpdatedAt: EVIDENCE_AT,
				},
			],
		});
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, { pending: [addition] }),
		);

		const forEditor = await read(USERS.editor);
		const forAttendee = await read(USERS.admin);

		expect(forEditor.sections.techStack.recommendedAdditions).toEqual([]);
		expect(forEditor.recommendations).toMatchObject({
			undecided: [
				{
					id: addition.id,
					rationale: null,
					proposedValue: null,
					evidence: [{ kind: "TRANSCRIPT", access: "restricted" }],
				},
			],
		});
		expect(JSON.stringify(forEditor)).not.toContain("Stripe");
		// The attendee may open it; it is gone, so it reads as unavailable.
		expect(forAttendee.recommendations).toMatchObject({
			undecided: [
				{
					rationale: "The call agreed to move billing to Stripe.",
					evidence: [{ kind: "TRANSCRIPT", access: "unavailable" }],
				},
			],
		});
	});

	it("skips evidence on request, giving a decider the accepted Overview and the count only", async () => {
		const { react } = seedUndecided();

		const full = await readOverview({
			projectId: PROJECT_A,
			userId: USERS.editor,
		});
		vi.clearAllMocks();
		const lean = await readOverview(
			{ projectId: PROJECT_A, userId: USERS.editor },
			{ skipEvidence: true },
		);

		expect(lean.canDecide).toBe(true);
		expect(lean.undecidedCount).toBe(2);
		expect(lean.recommendations).toEqual({ access: "count_only" });
		expect(lean.sections.techStack.recommendedAdditions).toEqual([]);
		expect(lean.sections.techStack.items).toEqual(
			full.sections.techStack.items,
		);
		expect(lean.sections.techStack.items[0]).toMatchObject({
			itemId: react.id,
			pendingFlags: ["STALE"],
		});
		for (const query of Object.values(evidenceQueries)) {
			expect(query).not.toHaveBeenCalled();
		}
	});

	it.each([
		["a Viewer", USERS.viewer],
		["a Commenter", USERS.commenter],
	])(
		"gives %s the undecided count and flag badges and no proposed value, rationale or evidence",
		async (_who, userId) => {
			const { react } = seedUndecided();

			const view = await read(userId);

			expect(view.canDecide).toBe(false);
			expect(view.undecidedCount).toBe(2);
			expect(view.sections.techStack.items[0]).toMatchObject({
				itemId: react.id,
				displayState: "STALE",
				pendingFlags: ["STALE"],
			});
			expect(view.sections.techStack.recommendedAdditions).toEqual([]);
			expect(view.recommendations).toEqual({ access: "count_only" });
			const wire = JSON.stringify(view);
			for (const secret of [
				"Redis",
				"Postgres 17",
				"The repository moved on.",
				"The roadmap plans a cache.",
				"Architecture notes",
				"src/cache.ts",
			]) {
				expect(wire).not.toContain(secret);
			}
			// Nothing about evidence was even looked up for them.
			expect(evidenceQueries.contexts).not.toHaveBeenCalled();
		},
	);

	it("gives a guest Editor from another organization the undecided recommendations, and a guest Viewer the count only", async () => {
		seedUndecided();

		const editorView = await read(USERS.guestEditor);
		const viewerView = await read(USERS.guestViewer);

		expect(editorView.canDecide).toBe(true);
		expect(editorView.recommendations.access).toBe("decider");
		expect(viewerView.canDecide).toBe(false);
		expect(viewerView.undecidedCount).toBe(2);
		expect(viewerView.recommendations).toEqual({ access: "count_only" });
	});

	it("resolves the flag for the project's organization: a guest whose own organization has it off still gets the feature", async () => {
		expect(world.flags.get(ORG_GUEST)).toBe(false);

		const view = await read(USERS.guestEditor);

		expect(view.projectId).toBe(PROJECT_A);
		expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			ORG_A,
		);
		expect(mocks.isFeatureEnabled).not.toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			ORG_GUEST,
		);
	});

	it("returns a section outcome with the time of the refresh that produced it and makes no availability query", async () => {
		const run = completedRun({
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
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, {
				runs: {
					lastCompleted: run,
					active: null,
					failedSinceLastCompleted: null,
				},
			}),
		);

		const view = await read(USERS.viewer);

		expect(view.sectionOutcomes).toEqual({
			refreshedAt: run.completedAt,
			outcomes: expect.objectContaining({
				techStack: {
					outcome: "INSUFFICIENT_CONTEXT",
					reasons: ["not-connected"],
				},
			}),
		});
		expect(view.lastCompletedRun).toMatchObject({
			id: run.id,
			completedAt: run.completedAt,
		});
		// An unclassified entry of that section shows Insufficient Context.
		expect(view.sections.techStack.items[0]?.displayState).toBe(
			"INSUFFICIENT_CONTEXT",
		);
		expect(view.sections.goals.items[0]?.displayState).toBe(
			"NOT_CLASSIFIED",
		);
		expect(mocks.getProjectContextAvailability).not.toHaveBeenCalled();
	});

	it("reports an active run and a failed attempt newer than the last completed run", async () => {
		const lastCompleted = completedRun();
		const active = completedRun({
			status: "RUNNING",
			completedAt: null,
			mode: "RECOMMEND_TO_BE",
			modeOverridden: true,
		});
		const failed = completedRun({
			status: "FAILED",
			completedAt: null,
			errorCode: "PROVIDER_ERROR",
		});
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, {
				runs: {
					lastCompleted,
					active,
					failedSinceLastCompleted: failed,
				},
			}),
		);

		const view = await read(USERS.viewer);

		expect(view.activeRun).toMatchObject({
			id: active.id,
			status: "RUNNING",
			mode: "RECOMMEND_TO_BE",
			modeOverridden: true,
		});
		expect(view.failedRun).toMatchObject({
			id: failed.id,
			errorCode: "PROVIDER_ERROR",
		});
	});

	it("returns superseded and outdated recommendations to a decider with their reasons, not counted as undecided; a Viewer gets neither", async () => {
		const run = completedRun();
		const pending = recommendation();
		const superseded = recommendation({
			status: "SUPERSEDED",
			statusReason: "VERDICT_CHANGED",
			rationale: "Superseded rationale.",
		});
		const outdated = recommendation({
			status: "OUTDATED",
			statusReason: "ITEM_CHANGED",
			rationale: "Outdated rationale.",
		});
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, {
				pending: [pending],
				recentlyClosed: [superseded, outdated],
				runs: {
					lastCompleted: run,
					active: null,
					failedSinceLastCompleted: null,
				},
			}),
		);

		const deciderView = await read(USERS.editor);
		const viewerView = await read(USERS.viewer);

		expect(deciderView.undecidedCount).toBe(1);
		if (deciderView.recommendations.access !== "decider") {
			throw new Error("expected the decider branch");
		}
		expect(
			deciderView.recommendations.undecided.map((row) => row.id),
		).toEqual([pending.id]);
		expect(deciderView.recommendations.superseded).toEqual([
			expect.objectContaining({
				id: superseded.id,
				status: "SUPERSEDED",
				statusReason: "VERDICT_CHANGED",
			}),
		]);
		expect(deciderView.recommendations.outdated).toEqual([
			expect.objectContaining({
				id: outdated.id,
				status: "OUTDATED",
				statusReason: "ITEM_CHANGED",
			}),
		]);
		expect(viewerView.undecidedCount).toBe(1);
		expect(viewerView.recommendations).toEqual({ access: "count_only" });
		expect(JSON.stringify(viewerView)).not.toContain(
			"Superseded rationale.",
		);
		expect(JSON.stringify(viewerView)).not.toContain("Outdated rationale.");
	});

	it("after the flag was off while a column changed, shows the affected recommendations as outdated and writes nothing", async () => {
		const react = item({
			section: "techStack",
			label: "React",
			position: 0,
		});
		const postgres = item({
			section: "techStack",
			label: "Postgres",
			position: 1,
		});
		const onPostgres = recommendation({
			targetItemId: postgres.id,
			targetLabelSnapshot: "Postgres",
		});
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, {
				// A save while the flag was off replaced Postgres with Go.
				project: { techStack: ["React", "Go"] },
				items: [react, postgres],
				pending: [onPostgres],
			}),
		);

		const view = await read(USERS.editor);

		expect(view.undecidedCount).toBe(0);
		expect(view.sections.techStack.items).toEqual([
			expect.objectContaining({ itemId: react.id, pendingFlags: [] }),
			expect.objectContaining({
				itemId: null,
				label: "Go",
				displayState: "NOT_CLASSIFIED",
			}),
		]);
		if (view.recommendations.access !== "decider") {
			throw new Error("expected the decider branch");
		}
		expect(view.recommendations.undecided).toEqual([]);
		expect(view.recommendations.outdated).toEqual([
			expect.objectContaining({
				id: onPostgres.id,
				status: "OUTDATED",
				statusReason: "ITEM_REMOVED_BY_COLUMN_WRITE",
				targetLabel: "Postgres",
			}),
		]);
		for (const write of writeMocks()) {
			expect(write).not.toHaveBeenCalled();
		}
	});

	it("serves the read on a trashed project, as projects.get does", async () => {
		const view = await read(USERS.editor, PROJECT_T);

		expect(view.projectId).toBe(PROJECT_T);
	});

	it("answers NOT_FOUND when the flag is off for the project's organization", async () => {
		world.flags.set(ORG_A, false);

		for (const userId of [USERS.owner, USERS.editor, USERS.viewer]) {
			expect(await refusal(read(userId))).toMatchObject({
				code: "NOT_FOUND",
				message: PROJECT_NOT_FOUND_MESSAGE,
			});
		}
		expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
	});

	it.each([
		["an outsider from another organization", USERS.outsider],
		[
			"an organization member with no row on the project",
			USERS.orgStranger,
		],
	])("answers NOT_FOUND to %s", async (_who, userId) => {
		expect(await refusal(read(userId))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
	});

	it("leaves out a recommendation whose stored value does not parse, from the count too", async () => {
		world.rows.set(
			PROJECT_A,
			overviewRows(PROJECT_A, {
				pending: [
					recommendation(),
					recommendation({
						kind: "ADD_ITEM",
						proposedValue: { kind: "nope" },
					}),
				],
			}),
		);

		const view = await read(USERS.editor);

		expect(view.undecidedCount).toBe(1);
	});
});

describe("Overview evidence resolution (Fizzy #2188)", () => {
	const viewerAccess = {
		permissions: resolveProjectPermissions("VIEWER"),
		source: "project-member" as const,
		organizationId: ORG_A,
		organizationDeleted: false,
		isVisible: true,
	};
	const editorAccess = {
		...viewerAccess,
		permissions: resolveProjectPermissions("EDITOR"),
	};
	const ref = (
		kind: string,
		sourceId: string,
		label = `label of ${sourceId}`,
	) =>
		({
			kind,
			sourceId,
			label,
			sourceUpdatedAt: EVIDENCE_AT,
		}) as never;

	it("returns evidence pointing at code only as its category to a caller without repository read access", async () => {
		world.contexts.set("ctx-1", {
			projectId: PROJECT_A,
			type: "FILE",
			title: "Brief notes",
		});

		const [resolved] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.viewer,
				access: viewerAccess,
			},
			[
				[
					ref("CODE_FILE", "ctx-secret", "src/secret.ts"),
					ref("CODE_MANIFEST", "atlas-1", "package.json"),
					ref("CONTEXT_SOURCE", "ctx-1"),
				],
			],
		);

		expect(resolved).toEqual([
			{ kind: "CODE_FILE", access: "restricted" },
			{ kind: "CODE_MANIFEST", access: "restricted" },
			{
				kind: "CONTEXT_SOURCE",
				access: "open",
				sourceId: "ctx-1",
				label: "Brief notes",
				sourceUpdatedAt: EVIDENCE_AT,
				// The page that shows a context depends on its type.
				contextType: "FILE",
			},
		]);
		// Not even looked up, so whether the code is still there stays hidden.
		expect(evidenceQueries.analyses).not.toHaveBeenCalled();
		expect(evidenceQueries.contexts).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ id: { in: ["ctx-1"] } }),
			}),
		);
	});

	it("opens code evidence for a repository reader by its stored label, with no context type", async () => {
		world.contexts.set("ctx-code", {
			projectId: PROJECT_A,
			type: "CODE_FILE",
			title: "indexed title",
		});
		world.analyses.set("atlas-1", { projectId: PROJECT_A });

		const [resolved] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: editorAccess,
			},
			[
				[
					ref("CODE_FILE", "ctx-code", "src/cache.ts"),
					ref("CODE_MANIFEST", "atlas-1", "package.json"),
				],
			],
		);

		expect(resolved).toEqual([
			{
				kind: "CODE_FILE",
				access: "open",
				sourceId: "ctx-code",
				label: "src/cache.ts",
				sourceUpdatedAt: EVIDENCE_AT,
			},
			{
				kind: "CODE_MANIFEST",
				access: "open",
				sourceId: "atlas-1",
				label: "package.json",
				sourceUpdatedAt: EVIDENCE_AT,
			},
		]);
	});

	it("marks code evidence whose source is gone as unavailable, with no label (Fizzy #2188)", async () => {
		// The code file was removed from the index and the analysis deleted;
		// a code file and an analysis of another project share nothing with
		// this one.
		world.analyses.set("atlas-other", { projectId: "proj-other" });
		world.contexts.set("ctx-code-other", {
			projectId: "proj-other",
			type: "CODE_FILE",
			title: "src/other.ts",
		});

		const [resolved] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: editorAccess,
			},
			[
				[
					ref("CODE_FILE", "ctx-code-gone", "src/cache.ts"),
					ref("CODE_FILE", "ctx-code-other", "src/other.ts"),
					ref("CODE_MANIFEST", "atlas-gone", "package.json"),
					ref("CODE_MANIFEST", "atlas-other", "package.json"),
				],
			],
		);

		expect(resolved).toEqual([
			{ kind: "CODE_FILE", access: "unavailable" },
			{ kind: "CODE_FILE", access: "unavailable" },
			{ kind: "CODE_MANIFEST", access: "unavailable" },
			{ kind: "CODE_MANIFEST", access: "unavailable" },
		]);
	});

	it("restricts code evidence that names a transcript the caller was not in (Fizzy #2188)", async () => {
		world.contexts.set("ctx-call", {
			projectId: PROJECT_A,
			type: "MEETING_TRANSCRIPT",
			title: "Pricing call",
		});
		world.parlumeSessions.push({
			projectId: PROJECT_A,
			transcriptContextId: "ctx-call",
			attendeeUserIds: [USERS.admin],
		});

		const [resolved] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: editorAccess,
			},
			[[ref("CODE_FILE", "ctx-call", "src/cache.ts")]],
		);

		expect(resolved).toEqual([{ kind: "CODE_FILE", access: "restricted" }]);
	});

	it("restricts code evidence on a non-code context to a repository reader who may not read context (Fizzy #2188)", async () => {
		world.contexts.set("ctx-analysis", {
			projectId: PROJECT_A,
			type: "FILE",
			title: "Architecture analysis",
		});
		const codeOnlyAccess = {
			...editorAccess,
			permissions: editorAccess.permissions.filter(
				(permission) => permission !== Permissions.CONTEXT_READ,
			),
		};
		const references = [ref("CODE_FILE", "ctx-analysis", "analysis.md")];

		const [withoutContextRead] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: codeOnlyAccess,
			},
			[references],
		);
		const [withContextRead] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: editorAccess,
			},
			[references],
		);

		expect(withoutContextRead).toEqual([
			{ kind: "CODE_FILE", access: "restricted" },
		]);
		// A gone row reads the same for that caller, so "restricted" does not
		// tell an existing non-code row apart from a missing one.
		const [goneWithoutContextRead] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: codeOnlyAccess,
			},
			[[ref("CODE_FILE", "ctx-gone", "analysis.md")]],
		);
		expect(goneWithoutContextRead).toEqual([
			{ kind: "CODE_FILE", access: "restricted" },
		]);
		expect(withContextRead?.[0]).toMatchObject({
			access: "open",
			label: "analysis.md",
		});
	});

	it("restricts a transcript of a meeting the caller was not in, opens it for an attendee, and marks a source that is gone as unavailable", async () => {
		world.contexts.set("ctx-transcript", {
			projectId: PROJECT_A,
			type: "MEETING_TRANSCRIPT",
			title: "Planning call",
		});
		world.parlumeSessions.push({
			projectId: PROJECT_A,
			transcriptContextId: "ctx-transcript",
			attendeeUserIds: [USERS.admin],
		});
		const references = [
			ref("TRANSCRIPT", "ctx-transcript"),
			ref("GENERATED_DOCUMENT", "doc-gone"),
		];

		const [forEditor] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: editorAccess,
			},
			[references],
		);
		const [forAttendee] = await resolveOverviewEvidence(
			{ projectId: PROJECT_A, userId: USERS.admin, access: editorAccess },
			[references],
		);

		expect(forEditor).toEqual([
			{ kind: "TRANSCRIPT", access: "restricted" },
			{ kind: "GENERATED_DOCUMENT", access: "unavailable" },
		]);
		expect(forAttendee?.[0]).toMatchObject({
			access: "open",
			label: "Planning call",
		});
	});

	it("resolves a source of another project as unavailable, never by its title", async () => {
		world.documents.set("doc-other", {
			projectId: "proj-other",
			title: "Another project's document",
		});

		const [resolved] = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: editorAccess,
			},
			[[ref("GENERATED_DOCUMENT", "doc-other")]],
		);

		expect(resolved).toEqual([
			{ kind: "GENERATED_DOCUMENT", access: "unavailable" },
		]);
	});

	it("looks every source table up once, however many references there are", async () => {
		for (const id of ["ctx-a", "ctx-b"]) {
			world.contexts.set(id, {
				projectId: PROJECT_A,
				type: "FILE",
				title: id,
			});
		}
		world.documents.set("doc-a", { projectId: PROJECT_A, title: "PRD" });
		world.stories.set("story-a", {
			projectId: PROJECT_A,
			identifier: "US-001",
			title: "Sign in",
		});

		const resolved = await resolveOverviewEvidence(
			{
				projectId: PROJECT_A,
				userId: USERS.editor,
				access: editorAccess,
			},
			[
				[
					ref("CONTEXT_SOURCE", "ctx-a"),
					ref("ROADMAP_ITEM", "story-a"),
				],
				[
					ref("CONTEXT_SOURCE", "ctx-b"),
					ref("GENERATED_DOCUMENT", "doc-a"),
				],
				[ref("PM_RECORD", "story-a")],
				[
					ref("CODE_MANIFEST", "atlas-a", "package.json"),
					ref("CODE_MANIFEST", "atlas-b", "go.mod"),
				],
			],
		);

		expect(evidenceQueries.contexts).toHaveBeenCalledTimes(1);
		expect(evidenceQueries.analyses).toHaveBeenCalledTimes(1);
		expect(evidenceQueries.documents).toHaveBeenCalledTimes(1);
		expect(evidenceQueries.stories).toHaveBeenCalledTimes(1);
		expect(evidenceQueries.parlume).toHaveBeenCalledTimes(1);
		expect(resolved[0]?.[1]).toMatchObject({
			access: "open",
			label: "US-001 Sign in",
		});
		expect(resolved[2]?.[0]).toMatchObject({
			kind: "PM_RECORD",
			access: "open",
		});
	});
});

describe("canDecideOverview, the one reviewer predicate (Fizzy #2188)", () => {
	const access = (
		role: "VIEWER" | "COMMENTER" | "EDITOR" | "PROJECT_ADMIN",
	) => ({
		permissions: resolveProjectPermissions(role),
		source: "project-member" as const,
		organizationId: ORG_A,
		organizationDeleted: false,
		isVisible: true,
	});

	it.each([
		["VIEWER", false],
		["COMMENTER", false],
		["EDITOR", true],
		["PROJECT_ADMIN", true],
	] as const)("a %s decides: %s", (role, expected) => {
		expect(canDecideOverview(access(role))).toBe(expected);
	});

	it("refuses a caller who cannot open the project, whatever their permissions", () => {
		expect(canDecideOverview(null)).toBe(false);
		expect(
			canDecideOverview({ ...access("PROJECT_ADMIN"), isVisible: false }),
		).toBe(false);
		expect(
			canDecideOverview({
				...access("EDITOR"),
				organizationDeleted: true,
			}),
		).toBe(false);
	});
});

describe("readOverview without the transport middleware (Fizzy #2188)", () => {
	// Later transports (MCP) call the command directly, so its own checks are
	// the only gate there.
	it("answers NOT_FOUND when the flag is off for the project's organization", async () => {
		world.flags.set(ORG_A, false);

		expect(
			await refusal(
				readOverview({ projectId: PROJECT_A, userId: USERS.editor }),
			),
		).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
	});

	it.each([
		["an outsider", USERS.outsider],
		[
			"an organization member with no row on the project",
			USERS.orgStranger,
		],
	])("answers NOT_FOUND to %s", async (_who, userId) => {
		expect(
			await refusal(readOverview({ projectId: PROJECT_A, userId })),
		).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.loadProjectOverviewRows).not.toHaveBeenCalled();
	});

	it("gives a Viewer the count only", async () => {
		seedUndecided();

		const view = await readOverview({
			projectId: PROJECT_A,
			userId: USERS.viewer,
		});

		expect(view.recommendations).toEqual({ access: "count_only" });
		expect(view.sections.techStack.recommendedAdditions).toEqual([]);
	});
});
