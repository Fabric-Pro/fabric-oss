/**
 * The Fabric knowledge index is refreshed only if this schedule exists, and
 * a self-hosted installation loads its bundled index without waiting a day
 * only if each worker start runs it once. Invokes the real bootstrap against
 * a fake ScheduleClient.
 */
import { ScheduleAlreadyRunning } from "@temporalio/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as workflows from "../../workflows/fabric-knowledge-refresh";
import {
	ensureFabricKnowledgeRefreshSchedule,
	FABRIC_KNOWLEDGE_REFRESH_SCHEDULE_ID,
} from "../ensure-fabric-knowledge-refresh-schedule";

const create = vi.fn();
const trigger = vi.fn();
const getHandle = vi.fn(() => ({ trigger }));
const scheduleClient = { create, getHandle } as unknown as Parameters<
	typeof ensureFabricKnowledgeRefreshSchedule
>[0];

beforeEach(() => {
	vi.clearAllMocks();
	create.mockResolvedValue(undefined);
	trigger.mockResolvedValue(undefined);
});

describe("ensureFabricKnowledgeRefreshSchedule", () => {
	it("registers a daily refresh that skips overlaps and runs once on creation", async () => {
		await ensureFabricKnowledgeRefreshSchedule(scheduleClient);

		expect(create).toHaveBeenCalledOnce();
		expect(create.mock.calls[0][0]).toMatchObject({
			scheduleId: "fabric-knowledge-refresh",
			spec: { cronExpressions: ["35 3 * * *"] },
			action: {
				type: "startWorkflow",
				workflowType: "fabricKnowledgeRefreshWorkflow",
				taskQueue: "fabric-worker",
				args: [],
			},
			policies: { overlap: "SKIP" },
			state: { paused: false, triggerImmediately: true },
		});
		expect(trigger).not.toHaveBeenCalled();
	});

	it("names a workflow that exists", () => {
		expect(Object.keys(workflows)).toContain(
			"fabricKnowledgeRefreshWorkflow",
		);
	});

	it("runs an existing schedule once now, skipping a run in progress", async () => {
		create.mockRejectedValue(
			new ScheduleAlreadyRunning(
				"exists",
				FABRIC_KNOWLEDGE_REFRESH_SCHEDULE_ID,
			),
		);

		await ensureFabricKnowledgeRefreshSchedule(scheduleClient);

		expect(getHandle).toHaveBeenCalledWith("fabric-knowledge-refresh");
		expect(trigger).toHaveBeenCalledWith("SKIP");
	});

	it("rethrows any other failure", async () => {
		create.mockRejectedValue(new Error("namespace not found"));

		await expect(
			ensureFabricKnowledgeRefreshSchedule(scheduleClient),
		).rejects.toThrow("namespace not found");
		expect(trigger).not.toHaveBeenCalled();
	});
});
