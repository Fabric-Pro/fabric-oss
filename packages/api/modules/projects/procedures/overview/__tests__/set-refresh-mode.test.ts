/**
 * `projects.overview.setRefreshMode` (Fizzy #2188): the project's default
 * Overview refresh mode, an admin-only setting. Changing it never starts a
 * refresh and is audited with the previous and the new mode.
 *
 * The rollout gate, the permission decision and the admin-settings rule are
 * the real ones over the world in `overview-harness.ts`; the settings write
 * is a mock returning the database package's typed results.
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
import { changeOverviewRefreshMode } from "../../../lib/overview/commands";
import { setOverviewRefreshModeProcedure } from "../set-refresh-mode";
import {
	auditRows,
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

function setMode(
	userId: string,
	mode = "RECOMMEND_TO_BE",
	projectId: string = PROJECT_A,
) {
	return call(setOverviewRefreshModeProcedure, { projectId, mode }, userId);
}

beforeEach(() => {
	resetWorld();
	vi.clearAllMocks();
	resetMocks();
	mocks.setOverviewRefreshMode.mockImplementation(
		async (input: { mode: string }) => ({
			status: "ok",
			previousMode: "DO_BOTH",
			mode: input.mode,
			changed: input.mode !== "DO_BOTH",
		}),
	);
});

describe("projects.overview.setRefreshMode", () => {
	it("declares PROJECT_UPDATE at the gate", () => {
		expect(declaredPermission(setOverviewRefreshModeProcedure)).toBe(
			"project:update",
		);
	});

	it.each([
		["an Editor", USERS.editor],
		["a guest Editor", USERS.guestEditor],
	])("refuses %s with FORBIDDEN and writes nothing", async (_who, userId) => {
		expect(await refusal(setMode(userId))).toMatchObject({
			code: "FORBIDDEN",
		});
		expect(mocks.setOverviewRefreshMode).not.toHaveBeenCalled();
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("refuses a Viewer with FORBIDDEN", async () => {
		expect(await refusal(setMode(USERS.viewer))).toMatchObject({
			code: "FORBIDDEN",
		});
	});

	it.each([
		["a project admin", USERS.admin],
		["the project's creator", USERS.owner],
	])(
		"lets %s set the mode, and audits the previous and the new mode",
		async (_who, userId) => {
			const result = await setMode(userId);

			expect(result).toEqual({
				mode: "RECOMMEND_TO_BE",
				previousMode: "DO_BOTH",
				changed: true,
			});
			expect(mocks.setOverviewRefreshMode).toHaveBeenCalledWith({
				projectId: PROJECT_A,
				mode: "RECOMMEND_TO_BE",
				changedById: userId,
			});
			expect(auditRows()).toEqual([
				expect.objectContaining({
					action: "project.overview.refresh_mode_changed",
					category: "project",
					organizationId: ORG_A,
					projectId: PROJECT_A,
					resource: {
						type: "project",
						id: PROJECT_A,
						name: "Example project",
					},
					metadata: {
						previousMode: "DO_BOTH",
						refreshMode: "RECOMMEND_TO_BE",
					},
				}),
			]);
		},
	);

	it("records nothing when the mode is already in effect", async () => {
		const result = await setMode(USERS.admin, "DO_BOTH");

		expect(result).toMatchObject({ changed: false });
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("refuses an unknown mode at the schema", async () => {
		expect(await refusal(setMode(USERS.admin, "SOMETIMES"))).toMatchObject({
			code: "BAD_REQUEST",
		});
		expect(mocks.setOverviewRefreshMode).not.toHaveBeenCalled();
	});

	it("refuses a trashed project with CONFLICT", async () => {
		mocks.setOverviewRefreshMode.mockResolvedValue({
			status: "refused",
			reason: "trashed",
		});

		expect(
			await refusal(setMode(USERS.admin, "RECOMMEND_TO_BE", PROJECT_T)),
		).toMatchObject({
			code: "CONFLICT",
			data: { code: "PROJECT_TRASHED", retryable: false },
		});
		expect(mocks.recordAudit).not.toHaveBeenCalled();
	});

	it("answers a held project lock with a retryable CONFLICT", async () => {
		mocks.setOverviewRefreshMode.mockResolvedValue({ status: "busy" });

		expect(await refusal(setMode(USERS.admin))).toMatchObject({
			code: "CONFLICT",
			data: { code: "OVERVIEW_BUSY", retryable: true },
		});
	});

	it.each([
		["an outsider from another organization", USERS.outsider],
		[
			"an organization member with no row on the project",
			USERS.orgStranger,
		],
	])("answers NOT_FOUND to %s", async (_who, userId) => {
		expect(await refusal(setMode(userId))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.setOverviewRefreshMode).not.toHaveBeenCalled();
	});

	it("answers NOT_FOUND to everyone when the flag is off", async () => {
		world.flags.set(ORG_A, false);

		for (const userId of [USERS.owner, USERS.admin, USERS.viewer]) {
			expect(await refusal(setMode(userId))).toMatchObject({
				code: "NOT_FOUND",
				message: PROJECT_NOT_FOUND_MESSAGE,
			});
		}
		expect(mocks.setOverviewRefreshMode).not.toHaveBeenCalled();
	});
});

describe("changeOverviewRefreshMode without the transport middleware (Fizzy #2188)", () => {
	const change = (userId: string) =>
		changeOverviewRefreshMode(
			{
				projectId: PROJECT_A,
				userId,
				request: {
					user: { id: userId, email: `${userId}@example.com` },
				},
			},
			"RECOMMEND_TO_BE",
		);

	it("answers NOT_FOUND when the flag is off for the project's organization", async () => {
		world.flags.set(ORG_A, false);

		expect(await refusal(change(USERS.admin))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.setOverviewRefreshMode).not.toHaveBeenCalled();
	});

	it.each([
		["an outsider", USERS.outsider],
		[
			"an organization member with no row on the project",
			USERS.orgStranger,
		],
	])("answers NOT_FOUND to %s", async (_who, userId) => {
		expect(await refusal(change(userId))).toMatchObject({
			code: "NOT_FOUND",
			message: PROJECT_NOT_FOUND_MESSAGE,
		});
		expect(mocks.setOverviewRefreshMode).not.toHaveBeenCalled();
	});

	it.each([
		["an Editor", USERS.editor],
		["a Viewer", USERS.viewer],
	])("refuses %s with FORBIDDEN", async (_who, userId) => {
		expect(await refusal(change(userId))).toMatchObject({
			code: "FORBIDDEN",
		});
		expect(mocks.setOverviewRefreshMode).not.toHaveBeenCalled();
	});
});
