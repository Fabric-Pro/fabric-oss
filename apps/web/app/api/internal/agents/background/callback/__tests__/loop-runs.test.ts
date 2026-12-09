/** fabric-bot callbacks never change a Fabric Loop run: its workflow owns its status. */
import { createHmac } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	findRun: vi.fn(),
	updateStatus: vi.fn(),
	addEvent: vi.fn(),
	getTemporalClient: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: { codingRun: { findUnique: m.findRun } },
	updateCodingRunStatus: m.updateStatus,
	addCodingRunEvent: m.addEvent,
}));
vi.mock("@repo/temporal", () => ({ getTemporalClient: m.getTemporalClient }));

import { POST as complete } from "../complete/route";
import { POST as reviewRequired } from "../review-required/route";

const SECRET = "example-callback-secret";
function request(path: string, payload: unknown) {
	const body = JSON.stringify(payload);
	const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
	return new Request(
		`https://app.example.com/api/internal/agents/background/callback/${path}`,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				"X-Fabric-Signature": signature,
			},
			body,
		},
	) as never;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv("FABRIC_CALLBACK_SECRET", SECRET);
	m.findRun.mockResolvedValue({
		id: "run-1",
		workflowId: "coding-run-run-1",
		status: "RUNNING",
		provider: "LOOP",
	});
});

it.each([
	[
		"complete",
		complete,
		{
			codingRunId: "run-1",
			workflowId: "coding-run-run-1",
			providerStatus: "completed",
		},
	],
	[
		"review-required",
		reviewRequired,
		{ codingRunId: "run-1", workflowId: "coding-run-run-1" },
	],
] as const)("%s leaves a Loop run alone", async (path, handler, payload) => {
	const response = await handler(request(path, payload));
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ skipped: "loop_run" });
	expect(m.updateStatus).not.toHaveBeenCalled();
	expect(m.addEvent).not.toHaveBeenCalled();
	expect(m.getTemporalClient).not.toHaveBeenCalled();
});
