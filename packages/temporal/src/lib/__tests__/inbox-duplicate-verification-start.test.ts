import { currentAiJobType } from "@repo/ai/lib/job-context";
import type { InboxDuplicatePair } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { startInboxDuplicateVerification } from "../inbox-duplicate-verification-start";

const mocks = vi.hoisted(() => ({
	getClient: vi.fn(),
	start: vi.fn(),
	warn: vi.fn(),
}));

vi.mock("../../client", () => ({ getTemporalClient: mocks.getClient }));
vi.mock("@repo/logs", () => ({ logger: { warn: mocks.warn } }));

const pairs: InboxDuplicatePair[] = [
	{
		item: { proposalId: "proposal-1", changeIndex: 0 },
		counterpart: { kind: "story", storyId: "story-1" },
		similarity: 0.9,
		proximate: false,
		focusKind: null,
	},
];
const params = { projectId: "project-1", userId: "user-1", pairs };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getClient.mockResolvedValue({ workflow: { start: mocks.start } });
});

describe("startInboxDuplicateVerification", () => {
	it("does not acquire a client when there are no candidate pairs", async () => {
		await startInboxDuplicateVerification({ ...params, pairs: [] });

		expect(mocks.getClient).not.toHaveBeenCalled();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it.each([
		{
			projectId: "project-1",
			organizationId: "org-1",
			expectedOrg: "org-1",
		},
		{
			projectId: "project-2",
			organizationId: undefined,
			expectedOrg: null,
		},
	])(
		"dispatches one background verification for $projectId",
		async ({ projectId, organizationId, expectedOrg }) => {
			let jobType: ReturnType<typeof currentAiJobType>;
			mocks.start.mockImplementation(async () => {
				jobType = currentAiJobType();
			});

			await startInboxDuplicateVerification({
				...params,
				projectId,
				organizationId,
			});

			expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
				"verifyInboxDuplicatesWorkflow",
				{
					taskQueue: "ai-chat",
					workflowId: `inbox-dup-verify-${projectId}`,
					workflowIdConflictPolicy: "USE_EXISTING",
					args: [
						{ ...params, projectId, organizationId: expectedOrg },
					],
				},
			);
			expect(jobType).toBe("duplicate-detection");
		},
	);

	it("logs a client failure without rejecting or starting a workflow", async () => {
		mocks.getClient.mockRejectedValueOnce(new Error("client unavailable"));

		await expect(
			startInboxDuplicateVerification(params),
		).resolves.toBeUndefined();

		expect(mocks.start).not.toHaveBeenCalled();
		expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
			"[Inbox Dup Verify] could not start verification",
			{
				projectId: params.projectId,
				pairs: 1,
				err: "client unavailable",
			},
		);
	});

	it("logs a failed start and allows the next check to try again", async () => {
		mocks.start.mockRejectedValueOnce("start unavailable");

		await expect(
			startInboxDuplicateVerification(params),
		).resolves.toBeUndefined();
		expect(mocks.start).toHaveBeenCalledTimes(1);
		expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
			"[Inbox Dup Verify] could not start verification",
			{ projectId: params.projectId, pairs: 1, err: "start unavailable" },
		);

		await startInboxDuplicateVerification(params);

		expect(mocks.start).toHaveBeenCalledTimes(2);
		expect(mocks.start.mock.calls[1]).toEqual(mocks.start.mock.calls[0]);
		expect(mocks.warn).toHaveBeenCalledTimes(1);
	});
});
