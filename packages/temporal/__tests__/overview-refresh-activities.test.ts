/**
 * Overview refresh activities (Fizzy #2188).
 *
 *   - generate: refuses before any model call when the flag is off or the
 *     starter lost access; runs the engine with the run's ids and mode, heartbeats, and
 *     turns engine errors into failures typed by their code, retryable only
 *     where a retry of the whole generation could help;
 *   - complete: re-reads the rollout flag for the organization that OWNS the
 *     project and the starter's live access before the completion
 *     transaction; either refusal writes nothing and ends the run FAILED;
 *   - the workflow's budgets fit its execution timeout, which fits the lease.
 */

import type { OverviewRefreshResult } from "@repo/database/src/project-overview-rules";
import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => ({
	mocks: {
		runOverviewRefreshEngine: vi.fn(),
		completeOverviewRefreshRun: vi.fn(),
		failOverviewRefreshRun: vi.fn(),
		isFeatureEnabled: vi.fn(),
		resolveProjectTenant: vi.fn(),
		resolveEffectiveProjectPermissions: vi.fn(),
		heartbeat: vi.fn(),
	},
}));

vi.mock("@repo/database", async () => {
	const { hasPermission, Permissions } =
		await vi.importActual<typeof import("../../permissions")>(
			"../../permissions",
		);
	return {
		completeOverviewRefreshRun: mocks.completeOverviewRefreshRun,
		failOverviewRefreshRun: mocks.failOverviewRefreshRun,
		isFeatureEnabled: mocks.isFeatureEnabled,
		resolveProjectTenant: mocks.resolveProjectTenant,
		hasPermission,
		Permissions,
	};
});

vi.mock("@repo/rag/lib/context-quality/project-access", () => ({
	resolveEffectiveProjectPermissions:
		mocks.resolveEffectiveProjectPermissions,
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../src/lib/overview-refresh/engine", () => ({
	runOverviewRefreshEngine: mocks.runOverviewRefreshEngine,
}));

vi.mock("../src/activities/lib/activity-liveness", () => ({
	activityCancellationSignal: () => undefined,
	safeHeartbeat: mocks.heartbeat,
	withHeartbeatTicker: <T>(fn: () => Promise<T>) => fn(),
}));

import { logger } from "@repo/logs";
import { Permissions } from "../../permissions";
import {
	completeOverviewRefresh,
	failOverviewRefresh,
	generateOverviewRefresh,
	type OverviewRefreshWorkflowInput,
} from "../src/activities/overview-refresh";
import { OverviewRefreshEngineError } from "../src/lib/overview-refresh/errors";
import {
	OVERVIEW_REFRESH_COMPLETE,
	OVERVIEW_REFRESH_FAIL,
	OVERVIEW_REFRESH_GENERATE,
} from "../src/workflows/overview-refresh-timing";

const INPUT: OverviewRefreshWorkflowInput = {
	runId: "run-1",
	projectId: "project-1",
	organizationId: "org-1",
	userId: "user-1",
	mode: "DO_BOTH",
};

const RESULT: OverviewRefreshResult = {
	sectionOutcomes: {
		brief: { outcome: "DETERMINED" },
		goals: { outcome: "DETERMINED" },
		featureSnapshot: { outcome: "DETERMINED" },
		techStack: { outcome: "DETERMINED" },
		projectTypes: { outcome: "DETERMINED" },
	},
	sourceCategories: ["CONTEXT_SOURCE"],
	recommendations: [],
	verdicts: [],
};

function editorAccess(overrides: Record<string, unknown> = {}) {
	return {
		permissions: [Permissions.PROJECT_READ, Permissions.PROJECT_UPDATE],
		source: "project-member",
		organizationId: "org-1",
		organizationDeleted: false,
		isVisible: true,
		...overrides,
	};
}

async function failureOf(
	promise: Promise<unknown>,
): Promise<ApplicationFailure> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(ApplicationFailure);
		return error as ApplicationFailure;
	}
	throw new Error("expected a failure");
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.resolveProjectTenant.mockResolvedValue({
		organizationId: "org-1",
		userId: null,
	});
	mocks.isFeatureEnabled.mockResolvedValue(true);
	mocks.resolveEffectiveProjectPermissions.mockResolvedValue(editorAccess());
	mocks.completeOverviewRefreshRun.mockResolvedValue({
		status: "completed",
		inserted: 0,
		merged: 0,
		superseded: 0,
		suppressed: 0,
		dropped: 0,
	});
	mocks.failOverviewRefreshRun.mockResolvedValue({ changed: true });
});

describe("generateOverviewRefresh", () => {
	it("runs the engine with the run's ids and mode, heartbeats on progress, and returns its result", async () => {
		mocks.runOverviewRefreshEngine.mockImplementation(
			async (_input: unknown, options: { onProgress: () => void }) => {
				options.onProgress();
				return RESULT;
			},
		);

		expect(await generateOverviewRefresh(INPUT)).toEqual(RESULT);
		expect(mocks.runOverviewRefreshEngine).toHaveBeenCalledWith(
			{
				projectId: "project-1",
				organizationId: "org-1",
				userId: "user-1",
				mode: "DO_BOTH",
			},
			expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
		);
		expect(mocks.heartbeat).toHaveBeenCalled();
	});

	it.each([
		["PROVIDER_ERROR", false],
		["RETRIEVAL_FAILED", false],
		["PROVIDER_REFUSED", true],
		["PROJECT_UNAVAILABLE", true],
		// The engine already retried each section: no retry of every section.
		["SECTION_OUTPUT_UNUSABLE", true],
	] as const)(
		"types an engine %s failure by its code (non-retryable: %s)",
		async (code, nonRetryable) => {
			mocks.runOverviewRefreshEngine.mockRejectedValue(
				new OverviewRefreshEngineError(code, "engine failed"),
			);

			const failure = await failureOf(generateOverviewRefresh(INPUT));

			expect(failure.type).toBe(code);
			expect(failure.nonRetryable).toBe(nonRetryable);
		},
	);

	it("logs which provider failed and how it answered, Fizzy #2188", async () => {
		const providerDetail = {
			provider: "OPENAI_DIRECT",
			model: "example-model",
			statusCode: 429,
			providerRetryable: true,
			failure: "rate_limit" as const,
			errorCode: "insufficient_quota",
			errorType: "insufficient_quota",
		};
		mocks.runOverviewRefreshEngine.mockRejectedValue(
			new OverviewRefreshEngineError("PROVIDER_ERROR", "engine failed", {
				section: "goals",
				providerDetail,
			}),
		);

		await failureOf(generateOverviewRefresh(INPUT));

		expect(logger.warn).toHaveBeenCalledWith(
			"[OverviewRefresh] Generation failed",
			expect.objectContaining({
				code: "PROVIDER_ERROR",
				section: "goals",
				provider: providerDetail,
			}),
		);
	});

	it("keeps the provider's own error out of the failure Temporal records, Fizzy #2188", async () => {
		const echoed = new Error(
			"no credits for sk-example-1234 at https://provider.example.com: the prompt",
		);
		mocks.runOverviewRefreshEngine.mockRejectedValue(
			new OverviewRefreshEngineError(
				"PROVIDER_ERROR",
				"The model provider failed on the goals request",
				{ section: "goals", cause: echoed },
			),
		);

		const failure = await failureOf(generateOverviewRefresh(INPUT));

		expect(failure).toMatchObject({
			type: "PROVIDER_ERROR",
			message: "The model provider failed on the goals request",
		});
		expect(failure.cause).toBeUndefined();
	});

	it("passes an AI configuration error through unwrapped, so its own type stays non-retryable", async () => {
		const error = new Error("No AI provider is configured");
		error.name = "AIProviderNotConfiguredError";
		mocks.runOverviewRefreshEngine.mockRejectedValue(error);

		await expect(generateOverviewRefresh(INPUT)).rejects.toBe(error);
	});

	it.each([
		[
			"the flag is off for the organization that owns the project",
			() => mocks.isFeatureEnabled.mockResolvedValue(false),
			"FEATURE_DISABLED",
		],
		[
			"the starter can no longer edit the project",
			() =>
				mocks.resolveEffectiveProjectPermissions.mockResolvedValue(
					editorAccess({ permissions: [Permissions.PROJECT_READ] }),
				),
			"STARTER_ACCESS_LOST",
		],
		[
			"the project has no owning organization any more",
			() => mocks.resolveProjectTenant.mockResolvedValue(null),
			"PROJECT_UNAVAILABLE",
		],
	] as const)(
		"refuses before any model call when %s",
		async (_why, arrange, code) => {
			mocks.resolveProjectTenant.mockResolvedValue({
				organizationId: "org-owner",
				userId: null,
			});
			mocks.resolveEffectiveProjectPermissions.mockResolvedValue(
				editorAccess({ organizationId: "org-1" }),
			);
			arrange();

			const failure = await failureOf(generateOverviewRefresh(INPUT));

			expect(failure.type).toBe(code);
			expect(failure.nonRetryable).toBe(true);
			expect(mocks.runOverviewRefreshEngine).not.toHaveBeenCalled();
			if (code === "FEATURE_DISABLED") {
				expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
					"PROJECT_OVERVIEW_REFRESH",
					"org-owner",
				);
			}
		},
	);

	it("fails as TIMED_OUT, not retryable, when the run passes its own deadline", async () => {
		const controller = new AbortController();
		const timeout = vi
			.spyOn(AbortSignal, "timeout")
			.mockReturnValue(controller.signal);
		mocks.runOverviewRefreshEngine.mockImplementation(async () => {
			controller.abort();
			throw new OverviewRefreshEngineError("PROVIDER_ERROR", "aborted");
		});

		const failure = await failureOf(generateOverviewRefresh(INPUT));

		expect(timeout).toHaveBeenCalledWith(
			OVERVIEW_REFRESH_GENERATE.deadlineMs,
		);
		expect(failure.type).toBe("TIMED_OUT");
		expect(failure.nonRetryable).toBe(true);
		timeout.mockRestore();
	});
});

describe("completeOverviewRefresh", () => {
	const complete = () =>
		completeOverviewRefresh({ ...INPUT, result: RESULT });

	it("re-checks the flag and the starter, then completes the run in one transaction", async () => {
		expect(await complete()).toEqual({ outcome: "COMPLETED" });
		expect(mocks.completeOverviewRefreshRun).toHaveBeenCalledWith({
			runId: "run-1",
			projectId: "project-1",
			organizationId: "org-1",
			result: RESULT,
		});
		expect(mocks.failOverviewRefreshRun).not.toHaveBeenCalled();
	});

	it("resolves the flag for the organization that owns the project", async () => {
		mocks.resolveProjectTenant.mockResolvedValue({
			organizationId: "org-owner",
			userId: null,
		});
		mocks.isFeatureEnabled.mockResolvedValue(false);

		await complete();

		expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			"org-owner",
		);
	});

	it("writes nothing and ends the run FAILED when the flag was turned off during the run", async () => {
		mocks.isFeatureEnabled.mockResolvedValue(false);

		expect(await complete()).toEqual({
			outcome: "FAILED",
			errorCode: "FEATURE_DISABLED",
		});
		expect(mocks.completeOverviewRefreshRun).not.toHaveBeenCalled();
		expect(mocks.failOverviewRefreshRun).toHaveBeenCalledWith({
			runId: "run-1",
			projectId: "project-1",
			errorCode: "FEATURE_DISABLED",
		});
	});

	it.each([
		[
			"was demoted to Viewer",
			editorAccess({ permissions: [Permissions.PROJECT_READ] }),
		],
		["lost every tie to the project", null],
		["can no longer open the project", editorAccess({ isVisible: false })],
		[
			"now reaches it through another organization",
			editorAccess({ organizationId: "org-other" }),
		],
	])(
		"writes nothing and ends the run FAILED when the starter %s",
		async (_why, access) => {
			mocks.resolveEffectiveProjectPermissions.mockResolvedValue(access);

			expect(await complete()).toEqual({
				outcome: "FAILED",
				errorCode: "STARTER_ACCESS_LOST",
			});
			expect(mocks.completeOverviewRefreshRun).not.toHaveBeenCalled();
			expect(mocks.failOverviewRefreshRun).toHaveBeenCalledWith(
				expect.objectContaining({ errorCode: "STARTER_ACCESS_LOST" }),
			);
		},
	);

	it("lets the project's creator complete without a project role", async () => {
		mocks.resolveEffectiveProjectPermissions.mockResolvedValue(
			editorAccess({ source: "owner", permissions: [] }),
		);

		expect(await complete()).toEqual({ outcome: "COMPLETED" });
	});

	it("ends FAILED when the project has no owning organization any more", async () => {
		mocks.resolveProjectTenant.mockResolvedValue(null);

		expect(await complete()).toEqual({
			outcome: "FAILED",
			errorCode: "PROJECT_UNAVAILABLE",
		});
		expect(mocks.completeOverviewRefreshRun).not.toHaveBeenCalled();
	});

	it("reports a run that had already ended without failing it again", async () => {
		mocks.completeOverviewRefreshRun.mockResolvedValue({
			status: "not_running",
		});

		expect(await complete()).toEqual({ outcome: "ALREADY_ENDED" });
		expect(mocks.failOverviewRefreshRun).not.toHaveBeenCalled();
	});

	it("passes on the completion's own failure code", async () => {
		mocks.completeOverviewRefreshRun.mockResolvedValue({
			status: "failed",
			errorCode: "PROJECT_UNAVAILABLE",
		});

		expect(await complete()).toEqual({
			outcome: "FAILED",
			errorCode: "PROJECT_UNAVAILABLE",
		});
	});

	it("retries when the project is busy", async () => {
		mocks.completeOverviewRefreshRun.mockResolvedValue({ status: "busy" });

		const failure = await failureOf(complete());

		expect(failure.type).toBe("OVERVIEW_BUSY");
		expect(failure.nonRetryable).toBe(false);
	});
});

describe("failOverviewRefresh", () => {
	it("ends the run FAILED with its code", async () => {
		expect(
			await failOverviewRefresh({
				runId: "run-1",
				projectId: "project-1",
				errorCode: "PROVIDER_ERROR",
			}),
		).toEqual({ changed: true });
		expect(mocks.failOverviewRefreshRun).toHaveBeenCalledWith({
			runId: "run-1",
			projectId: "project-1",
			errorCode: "PROVIDER_ERROR",
		});
	});
});

describe("budgets", () => {
	it("fits every activity's worst case inside the workflow's execution timeout, and that inside the lease", async () => {
		const {
			OVERVIEW_REFRESH_LEASE_MS,
			OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS,
		} = await vi.importActual<
			typeof import("../../database/prisma/queries/projects/overview-refresh-runs")
		>("../../database/prisma/queries/projects/overview-refresh-runs");
		const worstCase = (budget: {
			startToCloseMs: number;
			maximumAttempts: number;
			initialIntervalMs: number;
			maximumIntervalMs?: number;
		}) => {
			let total = budget.startToCloseMs * budget.maximumAttempts;
			for (let attempt = 1; attempt < budget.maximumAttempts; attempt++) {
				total += Math.min(
					budget.initialIntervalMs * 2 ** (attempt - 1),
					budget.maximumIntervalMs ?? Number.POSITIVE_INFINITY,
				);
			}
			return total;
		};

		expect(OVERVIEW_REFRESH_GENERATE.deadlineMs).toBeLessThan(
			OVERVIEW_REFRESH_GENERATE.startToCloseMs,
		);
		expect(
			worstCase(OVERVIEW_REFRESH_GENERATE) +
				worstCase(OVERVIEW_REFRESH_COMPLETE) +
				worstCase(OVERVIEW_REFRESH_FAIL),
		).toBeLessThanOrEqual(OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS);
		expect(OVERVIEW_REFRESH_LEASE_MS).toBeGreaterThan(
			OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS,
		);
	});
});
