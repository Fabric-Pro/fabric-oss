/**
 * `projects.overview.startRefresh` (Fizzy #2188): Refresh now. Refuses before
 * any row exists on the gate, the caller's access, a missing session or a
 * missing AI provider; claims one run; starts the workflow with ids only for
 * the project's OWNING organization; ends the run FAILED when the start
 * throws; audits the start with its mode and override marker.
 *
 * The rollout gate, the permission decision and the effective-permission
 * resolver are the real ones over the world in `overview-harness.ts`; the
 * claim and the failure write are mocks returning the database package's
 * typed results, and Temporal is a mock client.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const temporal = vi.hoisted(() => ({
	start: vi.fn(),
	getHandle: vi.fn(),
	describe: vi.fn(),
}));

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
vi.mock("../../../../../lib/temporal-correlation", () => ({
	// As the real helper: the caller's memo keys stay.
	withCorrelationMemo: <T extends { memo?: Record<string, unknown> }>(
		options: T,
	) => ({
		...options,
		memo: { ...options.memo, correlationId: "corr-1" },
	}),
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({
		workflow: { start: temporal.start, getHandle: temporal.getHandle },
	}),
}));

import { OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS } from "@repo/database";
import { PROJECT_NOT_FOUND_MESSAGE } from "../../../../../orpc/middleware/project-visibility";
import { assertProjectPermission } from "../../../../../orpc/middleware/require-permission";
import { startOverviewRefresh } from "../../../lib/overview/commands";
import { startOverviewRefreshProcedure } from "../start-refresh";
import {
	auditRows,
	BASE_TIME,
	call,
	declaredPermission,
	fakeDb,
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

function start(userId: string, mode?: string, projectId: string = PROJECT_A) {
	return call(
		startOverviewRefreshProcedure,
		{ projectId, ...(mode ? { mode } : {}) },
		userId,
	);
}

function claimedRun(fields: Record<string, unknown> = {}) {
	return {
		id: "run-new",
		projectId: PROJECT_A,
		organizationId: ORG_A,
		trigger: "MANUAL",
		mode: "DO_BOTH",
		modeOverridden: false,
		status: "RUNNING",
		startedById: USERS.editor,
		leaseExpiresAt: new Date(BASE_TIME.getTime() + 35 * 60 * 1000),
		errorCode: null,
		sectionOutcomes: null,
		sourceCategories: [],
		workflowId: `overview-refresh-${PROJECT_A}`,
		startedAt: BASE_TIME,
		completedAt: null,
		...fields,
	};
}

function noRowWritten() {
	expect(mocks.claimOverviewRefreshRun).not.toHaveBeenCalled();
	expect(temporal.start).not.toHaveBeenCalled();
	expect(mocks.recordAudit).not.toHaveBeenCalled();
}

beforeEach(() => {
	resetWorld();
	vi.clearAllMocks();
	resetMocks();
	temporal.start.mockReset();
	temporal.start.mockResolvedValue({ workflowId: "wf" });
	temporal.describe.mockReset();
	temporal.describe.mockRejectedValue(new Error("workflow not found"));
	temporal.getHandle.mockReset();
	temporal.getHandle.mockImplementation(() => ({
		describe: temporal.describe,
	}));
	mocks.claimOverviewRefreshRun.mockImplementation(
		async (input: { mode?: string }) => ({
			status: "ok",
			run: claimedRun(
				input.mode && input.mode !== "DO_BOTH"
					? { mode: input.mode, modeOverridden: true }
					: {},
			),
			expiredRunId: null,
		}),
	);
	mocks.failOverviewRefreshRun.mockResolvedValue({ changed: true });
});

describe("projects.overview.startRefresh", () => {
	it("declares PROJECT_UPDATE at the gate", () => {
		expect(declaredPermission(startOverviewRefreshProcedure)).toBe(
			"project:update",
		);
	});

	// A member's run may use a ChatGPT plan: their own or one the organization
	// shares. A guest's may not, since the shared plans are the organization's
	// and the plan pool does not check membership; their run stays on the
	// organization's provider, as before.
	it.each([
		["an Editor", USERS.editor, true],
		["a guest Editor from another organization", USERS.guestEditor, false],
		["the project's creator", USERS.owner, true],
	])(
		"lets %s start a run with the project's default mode, for the project's organization",
		async (_who, userId, planEligible) => {
			const result = await start(userId);

			expect(result).toEqual({
				runId: "run-new",
				status: "RUNNING",
				mode: "DO_BOTH",
				modeOverridden: false,
				startedAt: BASE_TIME,
			});
			expect(mocks.claimOverviewRefreshRun).toHaveBeenCalledWith({
				projectId: PROJECT_A,
				startedById: userId,
				mode: undefined,
				workflowId: `overview-refresh-${PROJECT_A}`,
			});
			expect(temporal.start).toHaveBeenCalledWith(
				"overviewRefreshWorkflow",
				expect.objectContaining({
					taskQueue: "ai-chat",
					workflowId: `overview-refresh-${PROJECT_A}`,
					workflowIdConflictPolicy: "FAIL",
					workflowExecutionTimeout:
						OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS,
					// The request's correlation id rides in the memo, beside
					// the run the execution serves.
					memo: { overviewRunId: "run-new", correlationId: "corr-1" },
					args: [
						{
							runId: "run-new",
							projectId: PROJECT_A,
							// The project's organization, even for a guest whose
							// session names their own.
							organizationId: ORG_A,
							userId,
							mode: "DO_BOTH",
							planEligible,
						},
					],
				}),
			);
		},
	);

	it("keeps a run off the ChatGPT plans when membership cannot be read", async () => {
		// Authorization reads membership too; the lookup fails only after the
		// claim, where the start decides plan eligibility.
		const { member } = fakeDb;
		const findFirst = member.findFirst;
		mocks.claimOverviewRefreshRun.mockImplementation(async () => {
			member.findFirst = async () => {
				throw new Error("database unavailable");
			};
			return { status: "ok", run: claimedRun(), expiredRunId: null };
		});
		try {
			await start(USERS.editor);
		} finally {
			member.findFirst = findFirst;
		}

		expect(temporal.start).toHaveBeenCalledWith(
			"overviewRefreshWorkflow",
			expect.objectContaining({
				args: [expect.objectContaining({ planEligible: false })],
			}),
		);
	});

	it("claims before it starts the workflow", async () => {
		const order: string[] = [];
		mocks.claimOverviewRefreshRun.mockImplementation(async () => {
			order.push("claim");
			return { status: "ok", run: claimedRun(), expiredRunId: null };
		});
		temporal.start.mockImplementation(async () => {
			order.push("start");
		});

		await start(USERS.editor);

		expect(order).toEqual(["claim", "start"]);
	});

	it("audits the start with the run, its mode and the override marker", async () => {
		await start(USERS.editor, "RECOMMEND_TO_BE");

		expect(mocks.claimOverviewRefreshRun).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "RECOMMEND_TO_BE" }),
		);
		expect(auditRows()).toEqual([
			expect.objectContaining({
				action: "project.overview.refresh_started",
				category: "project",
				organizationId: ORG_A,
				projectId: PROJECT_A,
				resource: {
					type: "project",
					id: PROJECT_A,
					name: "Example project",
				},
				metadata: {
					runId: "run-new",
					mode: "RECOMMEND_TO_BE",
					modeOverridden: true,
				},
			}),
		]);
	});

	it("answers a second start during a run with the active run's id and mode, even for another mode", async () => {
		mocks.claimOverviewRefreshRun.mockResolvedValue({
			status: "in_progress",
			runId: "run-active",
			mode: "DETERMINE_FROM_CONTEXT",
		});

		expect(
			await refusal(start(USERS.editor, "RECOMMEND_TO_BE")),
		).toMatchObject({
			code: "CONFLICT",
			data: {
				code: "OVERVIEW_REFRESH_IN_PROGRESS",
				runId: "run-active",
				mode: "DETERMINE_FROM_CONTEXT",
			},
		});
		expect(temporal.start).not.toHaveBeenCalled();
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("ends the run FAILED when the workflow start throws, and reports the failure", async () => {
		temporal.start.mockRejectedValue(new Error("temporal unreachable"));

		expect(await refusal(start(USERS.editor))).toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
			data: { code: "OVERVIEW_REFRESH_START_FAILED" },
		});
		expect(mocks.failOverviewRefreshRun).toHaveBeenCalledWith({
			runId: "run-new",
			projectId: PROJECT_A,
			errorCode: "WORKFLOW_START_FAILED",
		});
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("ends the run FAILED and answers busy when Temporal still holds the workflow id", async () => {
		const error = new Error("already started");
		error.name = "WorkflowExecutionAlreadyStartedError";
		temporal.start.mockRejectedValue(error);

		expect(await refusal(start(USERS.editor))).toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERVIEW_BUSY", retryable: true },
		});
		expect(mocks.failOverviewRefreshRun).toHaveBeenCalledWith(
			expect.objectContaining({ errorCode: "WORKFLOW_START_FAILED" }),
		);
	});

	function runningExecution(overviewRunId: string) {
		return {
			workflowId: `overview-refresh-${PROJECT_A}`,
			// Temporal's own execution run id, never the Overview run's.
			runId: "temporal-execution-1",
			status: { code: 1, name: "RUNNING" },
			memo: { overviewRunId, correlationId: "corr-1" },
		};
	}

	it.each([
		["a start that threw ambiguously", new Error("deadline exceeded")],
		[
			"a retried start that found its own execution",
			Object.assign(new Error("already started"), {
				name: "WorkflowExecutionAlreadyStartedError",
			}),
		],
	])(
		"keeps the run RUNNING and answers success after %s when the execution running under the id is this run's",
		async (_why, error) => {
			temporal.start.mockRejectedValue(error);
			temporal.describe.mockResolvedValue(runningExecution("run-new"));

			expect(await start(USERS.editor)).toMatchObject({
				runId: "run-new",
				status: "RUNNING",
			});
			expect(temporal.getHandle).toHaveBeenCalledWith(
				`overview-refresh-${PROJECT_A}`,
			);
			expect(mocks.failOverviewRefreshRun).not.toHaveBeenCalled();
			expect(auditRows()).toEqual([
				expect.objectContaining({
					action: "project.overview.refresh_started",
					metadata: expect.objectContaining({ runId: "run-new" }),
				}),
			]);
		},
	);

	it.each([
		[
			"runs for another run",
			() =>
				temporal.describe.mockResolvedValue(
					runningExecution("run-old"),
				),
		],
		[
			"is no longer running",
			() =>
				temporal.describe.mockResolvedValue({
					...runningExecution("run-new"),
					status: { code: 2, name: "COMPLETED" },
				}),
		],
		[
			"cannot be described",
			() => temporal.describe.mockRejectedValue(new Error("unreachable")),
		],
	])(
		"ends the run FAILED as before after an ambiguous start when the execution under the id %s",
		async (_why, arrange) => {
			temporal.start.mockRejectedValue(new Error("deadline exceeded"));
			arrange();

			expect(await refusal(start(USERS.editor))).toMatchObject({
				code: "INTERNAL_SERVER_ERROR",
				data: { code: "OVERVIEW_REFRESH_START_FAILED" },
			});
			expect(mocks.failOverviewRefreshRun).toHaveBeenCalledWith({
				runId: "run-new",
				projectId: PROJECT_A,
				errorCode: "WORKFLOW_START_FAILED",
			});
			expect(mocks.recordAudit).not.toHaveBeenCalled();
		},
	);

	it("ends the run FAILED and answers busy when the id is held by another run's execution", async () => {
		const error = new Error("already started");
		error.name = "WorkflowExecutionAlreadyStartedError";
		temporal.start.mockRejectedValue(error);
		temporal.describe.mockResolvedValue(runningExecution("run-old"));

		expect(await refusal(start(USERS.editor))).toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERVIEW_BUSY", retryable: true },
		});
		expect(mocks.failOverviewRefreshRun).toHaveBeenCalledWith(
			expect.objectContaining({ errorCode: "WORKFLOW_START_FAILED" }),
		);
	});

	it("refuses with AI_PROVIDER_NOT_CONFIGURED and creates no row when no provider is configured", async () => {
		mocks.isRoadmapRecommendationProviderAvailable.mockResolvedValue(false);

		expect(await refusal(start(USERS.editor))).toMatchObject({
			code: "PRECONDITION_FAILED",
			data: { code: "AI_PROVIDER_NOT_CONFIGURED" },
		});
		expect(
			mocks.isRoadmapRecommendationProviderAvailable,
		).toHaveBeenCalledWith({ projectId: PROJECT_A, organizationId: ORG_A });
		noRowWritten();
	});

	it.each([
		["a Viewer", USERS.viewer],
		["a Commenter", USERS.commenter],
		["a guest Viewer", USERS.guestViewer],
	])("refuses %s with FORBIDDEN and creates no row", async (_who, userId) => {
		expect(await refusal(start(userId))).toMatchObject({
			code: "FORBIDDEN",
		});
		noRowWritten();
	});

	it("answers NOT_FOUND to everyone and creates no row when the flag is off", async () => {
		world.flags.set(ORG_A, false);

		for (const userId of [USERS.owner, USERS.editor, USERS.viewer]) {
			expect(await refusal(start(userId))).toMatchObject({
				code: "NOT_FOUND",
				message: PROJECT_NOT_FOUND_MESSAGE,
			});
		}
		noRowWritten();
	});

	it.each([
		["an outsider from another organization", USERS.outsider],
		[
			"an organization member with no row on the project",
			USERS.orgStranger,
		],
	])("answers NOT_FOUND to %s", async (_who, userId) => {
		expect(await refusal(start(userId))).toMatchObject({
			code: "NOT_FOUND",
		});
		noRowWritten();
	});

	it("refuses an unknown mode at the schema", async () => {
		expect(await refusal(start(USERS.editor, "SOMETIMES"))).toMatchObject({
			code: "BAD_REQUEST",
		});
		noRowWritten();
	});

	it("refuses a trashed project with CONFLICT", async () => {
		mocks.claimOverviewRefreshRun.mockResolvedValue({
			status: "refused",
			reason: "trashed",
		});

		expect(
			await refusal(start(USERS.editor, undefined, PROJECT_T)),
		).toMatchObject({
			code: "CONFLICT",
			data: { code: "PROJECT_TRASHED" },
		});
		expect(temporal.start).not.toHaveBeenCalled();
	});

	it("answers a held project lock with a retryable CONFLICT", async () => {
		mocks.claimOverviewRefreshRun.mockResolvedValue({ status: "busy" });

		expect(await refusal(start(USERS.editor))).toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERVIEW_BUSY", retryable: true },
		});
		expect(temporal.start).not.toHaveBeenCalled();
	});
});

describe("startOverviewRefresh without the transport middleware (Fizzy #2188)", () => {
	it("refuses a caller that is not a browser session, such as an API key, before any row exists", async () => {
		expect(
			await refusal(
				startOverviewRefresh(
					{
						projectId: PROJECT_A,
						userId: USERS.editor,
						request: {
							user: {
								id: USERS.editor,
								email: "editor@example.com",
							},
							session: null,
						},
					},
					{},
				),
			),
		).toMatchObject({
			code: "FORBIDDEN",
			data: { code: "OVERVIEW_SESSION_REQUIRED" },
		});
		noRowWritten();
	});

	it("re-checks the caller's access itself", async () => {
		expect(
			await refusal(
				startOverviewRefresh(
					{
						projectId: PROJECT_A,
						userId: USERS.viewer,
						request: {
							user: {
								id: USERS.viewer,
								email: "viewer@example.com",
							},
							session: { id: "session-1" },
						},
					},
					{},
				),
			),
		).toMatchObject({ code: "FORBIDDEN" });
		noRowWritten();
	});
});
