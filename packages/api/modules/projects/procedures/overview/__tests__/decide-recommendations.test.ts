/**
 * `projects.overview.decideRecommendations` (Fizzy #2188): deciding Overview
 * recommendations by explicit id. Refuses before any write on the gate, the
 * caller's access (re-checked on every call) or a missing session; hands the
 * database one call carrying the decisions and the Brief bound; answers one
 * typed outcome per id, refusals included, without an HTTP error; maps a busy
 * or unavailable project to the existing Overview project errors; audits the call.
 *
 * The rollout gate, the permission decision and the effective-permission
 * resolver are the real ones over the world in `overview-harness.ts`; the
 * locked decide transaction is a mock returning the database package's typed
 * result. Its behaviour is covered against real Postgres in
 * `packages/database/__tests__/project-overview-recommendations.test.ts`.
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

import { db, OVERVIEW_DECISION_MAX_IDS } from "@repo/database";
import { INPUT_BOUNDS } from "../../../../../lib/zod-bounds";
import { assertProjectPermission } from "../../../../../orpc/middleware/require-permission";
import { decideOverviewRecommendations } from "../../../lib/overview/commands";
import { decideOverviewRecommendationsProcedure } from "../decide-recommendations";
import {
	auditRows,
	BASE_TIME,
	call,
	declaredPermission,
	mocks,
	ORG_A,
	PROJECT_A,
	PROJECT_T,
	refusal,
	resetMocks,
	resetWorld,
	USERS,
	usePermissionCheck,
	world,
} from "./overview-harness";

usePermissionCheck(assertProjectPermission);

function decideAs(
	userId: string,
	decisions: Array<Record<string, unknown>>,
	projectId: string = PROJECT_A,
) {
	return call(
		decideOverviewRecommendationsProcedure,
		{ projectId, decisions },
		userId,
	);
}

/** The command called directly, as another transport would. */
function decideDirectly(userId: string, sessionId: string | null = "s-1") {
	return decideOverviewRecommendations(
		{
			projectId: PROJECT_A,
			userId,
			request: {
				user: { id: userId, email: `${userId}@example.com` },
				session: sessionId ? { id: sessionId } : null,
			},
		},
		[{ recommendationId: "rec-1", decision: "accept" }],
	);
}

function decided(
	results: Array<Record<string, unknown>>,
	extra: Record<string, unknown> = {},
) {
	return {
		status: "ok",
		organizationId: ORG_A,
		results,
		columnsWritten: [],
		briefWritten: false,
		...extra,
	};
}

const APPLIED = {
	recommendationId: "rec-1",
	outcome: "APPLIED",
	section: "techStack",
	itemId: "item-1",
	classification: "TO_BE",
	confirmedAsCurrent: false,
	edited: false,
};

beforeEach(() => {
	resetWorld();
	vi.clearAllMocks();
	resetMocks();
	mocks.decideOverviewRecommendations.mockResolvedValue(
		decided([APPLIED], { columnsWritten: ["techStack"] }),
	);
});

describe("projects.overview.decideRecommendations", () => {
	it("hands the database the read's withholding rule: a meeting the decider did not attend is withheld, an attendee's and an open context are not (Fizzy #2188)", async () => {
		world.contexts.set("ctx-call", {
			projectId: PROJECT_A,
			type: "MEETING_TRANSCRIPT",
			title: "Pricing call",
		});
		world.contexts.set("ctx-arch", {
			projectId: PROJECT_A,
			type: "DOCUMENT",
			title: "Architecture notes",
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
			sourceUpdatedAt: BASE_TIME,
		} as const;
		const fromNotes = {
			kind: "CONTEXT_SOURCE",
			sourceId: "ctx-arch",
			label: "Architecture notes",
			sourceUpdatedAt: BASE_TIME,
		} as const;
		const gateFor = async (userId: string) => {
			mocks.decideOverviewRecommendations.mockClear();
			await decideAs(userId, [
				{ recommendationId: "rec-1", decision: "accept" },
			]);
			const input =
				mocks.decideOverviewRecommendations.mock.calls[0]?.[0];
			const gate = input.citesWithheldEvidence as (
				tx: unknown,
				lists: ReadonlyArray<ReadonlyArray<unknown>>,
			) => Promise<boolean[]>;
			return (lists: ReadonlyArray<ReadonlyArray<unknown>>) =>
				gate(lockedTx, lists);
		};
		// The rule reads through the transaction it is handed (the locked
		// one), never through its own connection.
		const lockedTx = {
			projectContext: {
				findMany: vi.fn((args: unknown) =>
					db.projectContext.findMany(args as never),
				),
			},
			parlumeMeetingSession: {
				findMany: vi.fn((args: unknown) =>
					db.parlumeMeetingSession.findMany(args as never),
				),
			},
		};

		const forEditor = await gateFor(USERS.editor);
		expect(
			await forEditor([
				[fromCall],
				[fromNotes],
				[fromNotes, fromCall],
				[],
			]),
		).toEqual([true, false, true, false]);
		expect(lockedTx.projectContext.findMany).toHaveBeenCalled();
		expect(lockedTx.parlumeMeetingSession.findMany).toHaveBeenCalled();

		const forAttendee = await gateFor(USERS.admin);
		expect(await forAttendee([[fromCall], [fromNotes]])).toEqual([
			false,
			false,
		]);
	});

	it("declares PROJECT_UPDATE at the gate", () => {
		expect(declaredPermission(decideOverviewRecommendationsProcedure)).toBe(
			"project:update",
		);
	});

	it("hands the database every decision in one call, with the Brief bound projects.update applies", async () => {
		const result = await decideAs(USERS.editor, [
			{ recommendationId: "rec-1", decision: "accept" },
			{
				recommendationId: "rec-2",
				decision: "accept",
				editedValue: { field: "text", value: "Redis 7" },
				confirmAsCurrent: true,
			},
			{ recommendationId: "rec-3", decision: "reject" },
			{ recommendationId: "rec-4", decision: "keep" },
			{ recommendationId: "rec-5", decision: "remove" },
		]);

		expect(mocks.decideOverviewRecommendations).toHaveBeenCalledTimes(1);
		expect(mocks.decideOverviewRecommendations).toHaveBeenCalledWith({
			projectId: PROJECT_A,
			decidedById: USERS.editor,
			citesWithheldEvidence: expect.any(Function),
			decisions: [
				{ recommendationId: "rec-1", decision: "ACCEPT" },
				{
					recommendationId: "rec-2",
					decision: "ACCEPT",
					editedValue: { field: "text", value: "Redis 7" },
					confirmAsCurrent: true,
				},
				{ recommendationId: "rec-3", decision: "REJECT" },
				{ recommendationId: "rec-4", decision: "KEEP" },
				{ recommendationId: "rec-5", decision: "REMOVE" },
			],
			briefMaxLength: 10_000,
		});
		expect(INPUT_BOUNDS.description).toBe(10_000);
		expect(result).toEqual({
			results: [APPLIED],
			columnsWritten: ["techStack"],
			briefWritten: false,
		});
	});

	it("answers each refused id with its outcome and no HTTP error, the decider named on an already-decided one", async () => {
		const decidedAt = new Date(BASE_TIME.getTime() + 60_000);
		mocks.decideOverviewRecommendations.mockResolvedValue(
			decided([
				APPLIED,
				{
					recommendationId: "rec-2",
					outcome: "OUTDATED",
					statusReason: "ITEM_CHANGED",
				},
				{
					recommendationId: "rec-3",
					outcome: "ALREADY_DECIDED",
					decision: "ACCEPT",
					decidedAt,
					decidedBy: { id: USERS.admin, name: "Example Admin" },
				},
				{
					recommendationId: "rec-4",
					outcome: "SUPERSEDED",
					statusReason: "SUPERSEDED_BY_NEW_VERDICT",
				},
				{
					recommendationId: "rec-5",
					outcome: "INVALID",
					reason: "flag_needs_resolution",
				},
			]),
		);

		const result = (await decideAs(
			USERS.editor,
			["rec-1", "rec-2", "rec-3", "rec-4", "rec-5"].map(
				(recommendationId) => ({
					recommendationId,
					decision: "accept",
				}),
			),
		)) as { results: Array<Record<string, unknown>> };

		expect(result.results.map((entry) => entry.outcome)).toEqual([
			"APPLIED",
			"OUTDATED",
			"ALREADY_DECIDED",
			"SUPERSEDED",
			"INVALID",
		]);
		expect(result.results[2]).toEqual({
			recommendationId: "rec-3",
			outcome: "ALREADY_DECIDED",
			decision: "ACCEPT",
			decidedAt,
			decidedBy: { id: USERS.admin, name: "Example Admin" },
		});
		expect(result.results[4]).toEqual({
			recommendationId: "rec-5",
			outcome: "INVALID",
			reason: "flag_needs_resolution",
		});
	});

	it("audits the decision with the confirm-as-current marker and the fields it rewrote, never the values", async () => {
		mocks.decideOverviewRecommendations.mockResolvedValue(
			decided(
				[
					{
						...APPLIED,
						classification: "AS_IS",
						confirmedAsCurrent: true,
					},
					{
						recommendationId: "rec-2",
						outcome: "APPLIED",
						section: "brief",
						itemId: null,
						classification: null,
						confirmedAsCurrent: false,
						edited: true,
					},
					{
						recommendationId: "rec-3",
						outcome: "OUTDATED",
						statusReason: "ITEM_CHANGED",
					},
				],
				{ columnsWritten: ["featureSnapshot"], briefWritten: true },
			),
		);

		await decideAs(USERS.editor, [
			{
				recommendationId: "rec-1",
				decision: "accept",
				confirmAsCurrent: true,
			},
			{
				recommendationId: "rec-2",
				decision: "accept",
				editedValue: { field: "text", value: "A secret-free brief." },
			},
			{ recommendationId: "rec-3", decision: "accept" },
		]);

		const rows = auditRows();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			action: "project.overview.recommendations_decided",
			category: "project",
			organizationId: ORG_A,
			projectId: PROJECT_A,
			resource: {
				type: "project",
				id: PROJECT_A,
				name: "Example project",
			},
			metadata: {
				changedFields: ["features", "description"],
				decisions: [
					{
						recommendationId: "rec-1",
						decision: "ACCEPT",
						outcome: "APPLIED",
						section: "techStack",
						itemId: "item-1",
						classification: "AS_IS",
						edited: false,
						confirmedAsCurrent: true,
					},
					{
						recommendationId: "rec-2",
						decision: "ACCEPT",
						outcome: "APPLIED",
						section: "brief",
						edited: true,
					},
					{
						recommendationId: "rec-3",
						decision: "ACCEPT",
						outcome: "OUTDATED",
					},
				],
			},
		});
		expect(JSON.stringify(rows[0])).not.toContain("A secret-free brief.");
	});

	it("records no audit row when every id was refused", async () => {
		mocks.decideOverviewRecommendations.mockResolvedValue(
			decided([
				{
					recommendationId: "rec-1",
					outcome: "OUTDATED",
					statusReason: "BRIEF_CHANGED",
				},
			]),
		);

		await decideAs(USERS.editor, [
			{ recommendationId: "rec-1", decision: "accept" },
		]);

		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("lets a guest Editor from another organization decide, audited under the project's organization", async () => {
		await decideAs(USERS.guestEditor, [
			{ recommendationId: "rec-1", decision: "accept" },
		]);

		const [input] = mocks.decideOverviewRecommendations.mock.calls[0] as [
			Record<string, unknown>,
		];
		// The database takes the organization from the locked project row:
		// the command passes none, so the guest's session one cannot leak in.
		expect(input).not.toHaveProperty("organizationId");
		expect(input.decidedById).toBe(USERS.guestEditor);
		expect(auditRows()[0]).toMatchObject({ organizationId: ORG_A });
	});

	it.each([
		["a Viewer", USERS.viewer],
		["a Commenter", USERS.commenter],
		["a guest Viewer from another organization", USERS.guestViewer],
	])("refuses %s with FORBIDDEN and writes nothing", async (_who, userId) => {
		expect(
			await refusal(
				decideAs(userId, [
					{ recommendationId: "rec-1", decision: "accept" },
				]),
			),
		).toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.decideOverviewRecommendations).not.toHaveBeenCalled();
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("answers NOT_FOUND to everyone and writes nothing when the flag is off", async () => {
		world.flags.set(ORG_A, false);

		expect(
			await refusal(
				decideAs(USERS.editor, [
					{ recommendationId: "rec-1", decision: "accept" },
				]),
			),
		).toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.decideOverviewRecommendations).not.toHaveBeenCalled();
	});

	it.each([
		[
			"a duplicate id",
			[
				{ recommendationId: "rec-1", decision: "accept" },
				{ recommendationId: "rec-1", decision: "reject" },
			],
		],
		[
			"more ids than the bound",
			Array.from(
				{ length: OVERVIEW_DECISION_MAX_IDS + 1 },
				(_, index) => ({
					recommendationId: `rec-${index}`,
					decision: "accept",
				}),
			),
		],
		["no ids", []],
		[
			"an unknown decision",
			[{ recommendationId: "rec-1", decision: "approve" }],
		],
		[
			"an unknown edit field",
			[
				{
					recommendationId: "rec-1",
					decision: "accept",
					editedValue: { field: "rationale", value: "x" },
				},
			],
		],
	])("refuses %s at the schema", async (_what, decisions) => {
		expect(await refusal(decideAs(USERS.editor, decisions))).toMatchObject({
			code: "BAD_REQUEST",
		});
		expect(mocks.decideOverviewRecommendations).not.toHaveBeenCalled();
	});

	it.each([
		[{ status: "busy" }, "CONFLICT", "OVERVIEW_BUSY"],
		[
			{ status: "refused", reason: "trashed" },
			"CONFLICT",
			"PROJECT_TRASHED",
		],
		[
			{ status: "refused", reason: "not_active" },
			"CONFLICT",
			"PROJECT_NOT_ACTIVE",
		],
	])("maps a %o project to %s %s", async (unavailable, code, dataCode) => {
		mocks.decideOverviewRecommendations.mockResolvedValue(unavailable);

		expect(
			await refusal(
				decideAs(
					USERS.editor,
					[{ recommendationId: "rec-1", decision: "accept" }],
					unavailable.status === "refused" ? PROJECT_T : PROJECT_A,
				),
			),
		).toMatchObject({ code, data: { code: dataCode } });
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("answers a transaction timeout or deadlock as a retryable OVERVIEW_BUSY", async () => {
		mocks.decideOverviewRecommendations.mockRejectedValue(
			Object.assign(new Error("deadlock detected"), { code: "40P01" }),
		);

		expect(
			await refusal(
				decideAs(USERS.editor, [
					{ recommendationId: "rec-1", decision: "accept" },
				]),
			),
		).toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERVIEW_BUSY", retryable: true },
		});
	});
});

describe("decideOverviewRecommendations without the transport middleware (Fizzy #2188)", () => {
	it("refuses a caller that is not a browser session, such as an API key, before any write", async () => {
		expect(await refusal(decideDirectly(USERS.editor, null))).toMatchObject(
			{
				code: "FORBIDDEN",
				data: { code: "OVERVIEW_SESSION_REQUIRED" },
			},
		);
		expect(mocks.decideOverviewRecommendations).not.toHaveBeenCalled();
	});

	it("refuses a Viewer and a guest Viewer itself", async () => {
		expect(await refusal(decideDirectly(USERS.viewer))).toMatchObject({
			code: "FORBIDDEN",
		});
		expect(await refusal(decideDirectly(USERS.guestViewer))).toMatchObject({
			code: "FORBIDDEN",
		});
		expect(mocks.decideOverviewRecommendations).not.toHaveBeenCalled();
	});

	it("refuses a reviewer demoted between two calls on the second", async () => {
		await decideDirectly(USERS.editor);
		expect(mocks.decideOverviewRecommendations).toHaveBeenCalledTimes(1);

		world.projectMembers.set(`${PROJECT_A}:${USERS.editor}`, "VIEWER");

		expect(await refusal(decideDirectly(USERS.editor))).toMatchObject({
			code: "FORBIDDEN",
		});
		expect(mocks.decideOverviewRecommendations).toHaveBeenCalledTimes(1);
	});
});
