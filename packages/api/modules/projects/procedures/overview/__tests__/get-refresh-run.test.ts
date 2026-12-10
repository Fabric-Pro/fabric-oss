/**
 * `projects.overview.getRefreshRun` (Fizzy #2188): the polling read of one
 * refresh run. Anyone who reads the project may poll it; it carries no
 * recommendation content, reads through the project's owning organization,
 * and writes nothing.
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

import { PROJECT_NOT_FOUND_MESSAGE } from "../../../../../orpc/middleware/project-visibility";
import { assertProjectPermission } from "../../../../../orpc/middleware/require-permission";
import { getOverviewRefreshRunProcedure } from "../get-refresh-run";
import {
	BASE_TIME,
	call,
	completedRun,
	declaredPermission,
	mocks,
	ORG_A,
	PROJECT_A,
	refusal,
	resetMocks,
	resetWorld,
	USERS,
	usePermissionCheck,
	world,
	writeMocks,
} from "./overview-harness";

usePermissionCheck(assertProjectPermission);

function poll(userId: string, runId = "run-1") {
	return call(
		getOverviewRefreshRunProcedure,
		{ projectId: PROJECT_A, runId },
		userId,
	);
}

beforeEach(() => {
	resetWorld();
	vi.clearAllMocks();
	resetMocks();
	mocks.readOverviewRefreshRun.mockResolvedValue({
		...completedRun({
			id: "run-1",
			mode: "RECOMMEND_TO_BE",
			modeOverridden: true,
		}),
		projectId: PROJECT_A,
		organizationId: ORG_A,
		workflowId: `overview-refresh-${PROJECT_A}`,
	});
});

describe("projects.overview.getRefreshRun", () => {
	it("declares PROJECT_READ at the gate", () => {
		expect(declaredPermission(getOverviewRefreshRunProcedure)).toBe(
			"project:read",
		);
	});

	it.each([
		["a Viewer", USERS.viewer],
		["an Editor", USERS.editor],
		["a guest Viewer", USERS.guestViewer],
	])(
		"returns the run's status, mode, override marker and section outcomes to %s, and nothing else",
		async (_who, userId) => {
			const result = await poll(userId);

			expect(result).toEqual({
				id: "run-1",
				status: "COMPLETED",
				trigger: "MANUAL",
				mode: "RECOMMEND_TO_BE",
				modeOverridden: true,
				startedAt: BASE_TIME,
				completedAt: new Date(BASE_TIME.getTime() + 5 * 60 * 1000),
				errorCode: null,
				sectionOutcomes: {
					brief: { outcome: "DETERMINED" },
					goals: { outcome: "DETERMINED" },
					featureSnapshot: { outcome: "DETERMINED" },
					techStack: { outcome: "DETERMINED" },
					projectTypes: { outcome: "DETERMINED" },
				},
			});
			expect(mocks.readOverviewRefreshRun).toHaveBeenCalledWith({
				runId: "run-1",
				projectId: PROJECT_A,
				organizationId: ORG_A,
			});
			for (const write of writeMocks()) {
				expect(write).not.toHaveBeenCalled();
			}
		},
	);

	it("reports a RUNNING run past its lease as FAILED with LEASE_EXPIRED, deriving it without a write", async () => {
		const now = Date.now();
		const running = {
			...completedRun({
				id: "run-1",
				status: "RUNNING",
				completedAt: null,
				sectionOutcomes: null,
			}),
			projectId: PROJECT_A,
			organizationId: ORG_A,
			workflowId: `overview-refresh-${PROJECT_A}`,
		};
		mocks.readOverviewRefreshRun.mockResolvedValue({
			...running,
			leaseExpiresAt: new Date(now - 1_000),
		});

		expect(await poll(USERS.viewer)).toMatchObject({
			id: "run-1",
			status: "FAILED",
			errorCode: "LEASE_EXPIRED",
			completedAt: null,
		});
		for (const write of writeMocks()) {
			expect(write).not.toHaveBeenCalled();
		}

		mocks.readOverviewRefreshRun.mockResolvedValue({
			...running,
			leaseExpiresAt: new Date(now + 60_000),
		});
		expect(await poll(USERS.viewer)).toMatchObject({
			status: "RUNNING",
			errorCode: null,
		});
	});

	it("answers NOT_FOUND for a run that is not this project's", async () => {
		mocks.readOverviewRefreshRun.mockResolvedValue(null);

		expect(
			await refusal(poll(USERS.editor, "run-elsewhere")),
		).toMatchObject({
			code: "NOT_FOUND",
			data: { code: "OVERVIEW_REFRESH_RUN_NOT_FOUND" },
		});
	});

	it.each([
		["an outsider from another organization", USERS.outsider],
		[
			"an organization member with no row on the project",
			USERS.orgStranger,
		],
	])("answers NOT_FOUND to %s and reads no run", async (_who, userId) => {
		expect(await refusal(poll(userId))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.readOverviewRefreshRun).not.toHaveBeenCalled();
	});

	it("answers NOT_FOUND when the flag is off", async () => {
		world.flags.set(ORG_A, false);

		expect(await refusal(poll(USERS.editor))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.readOverviewRefreshRun).not.toHaveBeenCalled();
	});
});
