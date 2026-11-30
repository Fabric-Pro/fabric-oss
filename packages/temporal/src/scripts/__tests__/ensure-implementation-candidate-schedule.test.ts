import { ScheduleAlreadyRunning } from "@temporalio/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureImplementationCandidateSchedule } from "../ensure-implementation-candidate-schedule";

const create = vi.fn();
beforeEach(() => {
	vi.resetAllMocks();
	create.mockResolvedValue(undefined);
});

describe("implementation candidate schedule", () => {
	it("runs daily with bounded missed-scan recovery and no overlapping runs", async () => {
		await ensureImplementationCandidateSchedule({ create });
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({
				scheduleId: "implementation-candidate-scan",
				spec: { cronExpressions: ["20 3 * * *"] },
				action: {
					type: "startWorkflow",
					workflowType: "implementationCandidateScanWorkflow",
					taskQueue: "fabric-worker",
					args: [],
				},
				policies: { overlap: "SKIP", catchupWindow: "1 hour" },
				state: expect.objectContaining({ paused: false }),
			}),
		);
	});

	it("preserves the operator's existing schedule state on worker restart", async () => {
		create.mockRejectedValue(
			new ScheduleAlreadyRunning(
				"exists",
				"implementation-candidate-scan",
			),
		);
		await expect(
			ensureImplementationCandidateSchedule({ create }),
		).resolves.toBeUndefined();
	});

	it("surfaces registration failures", async () => {
		create.mockRejectedValue(new Error("unavailable"));
		await expect(
			ensureImplementationCandidateSchedule({ create }),
		).rejects.toThrow("unavailable");
	});
});
