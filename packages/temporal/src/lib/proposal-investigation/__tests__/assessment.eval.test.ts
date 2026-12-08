/**
 * Evaluation of the pre-investigation assessment (the classifier that scores
 * how much an item needs a pre-investigation).
 *
 * The metric checks always run. The live run asks the real model to score
 * the labeled cases and needs an AI provider: set PRE_INVESTIGATE_EVAL_USER_ID
 * and PRE_INVESTIGATE_EVAL_ORG_ID to a local user and organization with one
 * configured, then
 *
 *   pnpm --filter @repo/temporal test src/lib/proposal-investigation/__tests__/assessment.eval
 *
 * It prints accuracy, precision, recall and the misses, and fails below the
 * floors set here.
 */

import { describe, expect, it } from "vitest";
import { ASSESSMENT_CASES, evaluateAssessments } from "../assessment-eval";
import { DEFAULT_PRE_INVESTIGATE_THRESHOLD } from "../index";

const EVAL_USER_ID = process.env.PRE_INVESTIGATE_EVAL_USER_ID;
const EVAL_ORG_ID = process.env.PRE_INVESTIGATE_EVAL_ORG_ID;
const EVAL_PROJECT_ID = process.env.PRE_INVESTIGATE_EVAL_PROJECT_ID;

/** The classifier must sort at least this share of the cases right. */
const MIN_ACCURACY = 0.8;
/** And find at least this share of the items that need a look. */
const MIN_RECALL = 0.8;

describe("assessment cases", () => {
	it("are balanced, unique and indexed", () => {
		const labels = ASSESSMENT_CASES.map((c) => c.label);
		expect(
			labels.filter((l) => l === "investigate").length,
		).toBeGreaterThanOrEqual(5);
		expect(
			labels.filter((l) => l === "skip").length,
		).toBeGreaterThanOrEqual(5);
		const indexes = ASSESSMENT_CASES.map((c) => c.change.index);
		expect(new Set(indexes).size).toBe(indexes.length);
		const titles = ASSESSMENT_CASES.map((c) => c.change.title);
		expect(new Set(titles).size).toBe(titles.length);
	});
});

describe("evaluateAssessments", () => {
	const cases = [
		{
			label: "investigate" as const,
			change: { index: 0, type: "feature", action: "create", title: "A" },
		},
		{
			label: "investigate" as const,
			change: { index: 1, type: "feature", action: "create", title: "B" },
		},
		{
			label: "skip" as const,
			change: { index: 2, type: "feature", action: "create", title: "C" },
		},
		{
			label: "skip" as const,
			change: { index: 3, type: "feature", action: "create", title: "D" },
		},
	];

	it("scores a perfect run", () => {
		const metrics = evaluateAssessments(
			cases,
			new Map([
				[0, 95],
				[1, 80],
				[2, 10],
				[3, 79],
			]),
			80,
		);

		expect(metrics).toMatchObject({
			accuracy: 1,
			precision: 1,
			recall: 1,
			misses: [],
		});
	});

	it("counts a missing score as not flagged and names the misses", () => {
		const metrics = evaluateAssessments(
			cases,
			new Map([
				[0, 95],
				[2, 90],
			]),
			80,
		);

		expect(metrics.accuracy).toBe(0.5);
		expect(metrics.precision).toBe(0.5);
		expect(metrics.recall).toBe(0.5);
		expect(metrics.misses.map((m) => m.title)).toEqual(["B", "C"]);
	});
});

describe.skipIf(!EVAL_USER_ID || !EVAL_ORG_ID)(
	"assessment against the live model",
	() => {
		it("sorts the labeled cases at the default threshold", async () => {
			const { assessChanges } = await import("../index");
			const assessments = await assessChanges({
				projectId: EVAL_PROJECT_ID ?? "eval-project",
				userId: EVAL_USER_ID as string,
				organizationId: EVAL_ORG_ID as string,
				changes: ASSESSMENT_CASES.map((c) => c.change),
			});
			const metrics = evaluateAssessments(
				ASSESSMENT_CASES,
				new Map(assessments.map((a) => [a.ref.index, a.score])),
				DEFAULT_PRE_INVESTIGATE_THRESHOLD,
			);
			console.info(
				"[pre-investigation eval]",
				JSON.stringify(metrics, null, 2),
			);

			expect(metrics.accuracy).toBeGreaterThanOrEqual(MIN_ACCURACY);
			expect(metrics.recall).toBeGreaterThanOrEqual(MIN_RECALL);
		}, 120_000);
	},
);
