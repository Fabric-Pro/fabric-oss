import { expect, it } from "vitest";
import { answerIdFor, latestLoopDecision, loopSnapshotOf } from "../loop-runs";

it("reads the Loop snapshot defensively", () => {
	expect(loopSnapshotOf(null)).toBeNull();
	expect(loopSnapshotOf({ loop: "nope" })).toBeNull();
	expect(
		loopSnapshotOf({
			loop: {
				checkpoint: { id: "cp-1", stage: "plan" },
				risk: "low",
				fileScope: ["a.ts", 3],
				parts: [
					{ title: "One", criteria: ["x", null] },
					{ nope: true },
				],
				part: 0,
				unreachable: true,
			},
		}),
	).toEqual({
		checkpoint: { id: "cp-1", stage: "plan" },
		risk: "low",
		fileScope: ["a.ts"],
		parts: [{ title: "One", criteria: ["x"] }],
		part: 0,
		unreachable: true,
		state: null,
		unmet: [],
		criteria: [],
	});
});

it("finds the newest answer for a checkpoint, ignoring other events and checkpoints", () => {
	const events = [
		{
			eventType: "loop_decision",
			payloadJson: {
				state: "refused",
				decision: "approve",
				checkpoint: "cp-1",
				createdAt: "2026-12-08T10:00:00Z",
			},
		},
		{
			eventType: "loop_decision",
			payloadJson: {
				state: "sent",
				decision: "revise",
				checkpoint: "cp-1",
				createdAt: "2026-12-08T10:05:00Z",
			},
		},
		{
			eventType: "loop_decision",
			payloadJson: {
				state: "queued",
				decision: "approve",
				checkpoint: "cp-2",
				createdAt: "2026-12-08T10:09:00Z",
			},
		},
		{
			eventType: "status_change",
			payloadJson: {
				state: "queued",
				decision: "approve",
				checkpoint: "cp-1",
				createdAt: "2026-12-08T11:00:00Z",
			},
		},
		{
			eventType: "loop_decision",
			payloadJson: {
				state: "bogus",
				decision: "approve",
				checkpoint: "cp-1",
				createdAt: "2026-12-08T12:00:00Z",
			},
		},
	];
	expect(latestLoopDecision(events, "cp-1")).toMatchObject({
		state: "sent",
		decision: "revise",
	});
	const queued = [
		{
			eventType: "loop_decision",
			payloadJson: {
				state: "queued",
				decision: "approve",
				checkpoint: "cp-1",
				createdAt: "2026-12-08T10:00:00Z",
			},
		},
	];
	const at = Date.parse("2026-12-08T10:00:00Z");
	expect(latestLoopDecision(queued, "cp-1", at + 14 * 60_000)?.state).toBe(
		"queued",
	);
	expect(latestLoopDecision(queued, "cp-1", at + 16 * 60_000)?.state).toBe(
		"expired",
	);
	expect(latestLoopDecision(events, "cp-3")).toBeNull();
});

it("keeps an answer's id for the same answer and makes a new one otherwise", () => {
	let n = 0;
	const next = () => `id-${++n}`;
	const first = answerIdFor(null, "cp-1\\napprove\\n", next);
	expect(answerIdFor(first, "cp-1\\napprove\\n", next)).toBe(first);
	expect(answerIdFor(first, "cp-1\\nreject\\n", next).id).toBe("id-2");
});
