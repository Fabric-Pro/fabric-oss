/**
 * Evaluation of the pre-investigation assessment: labeled backlog items and
 * the metrics a run of the classifier is judged by.
 *
 * "investigate": the item holds a step Fabric can do by reading the project's
 * sources (find, list, check, research, confirm). It should score at or above
 * the threshold. "skip": nothing to look up (a new build, a decision, a note).
 * It should score below. The cases are synthetic.
 */

import type { InvestigationChangeInput } from "./index";

export type AssessmentLabel = "investigate" | "skip";

export interface AssessmentCase {
	label: AssessmentLabel;
	change: InvestigationChangeInput;
}

let next = 0;
const item = (
	label: AssessmentLabel,
	type: "feature" | "bug",
	title: string,
	description: string,
): AssessmentCase => ({
	label,
	change: { index: next++, type, action: "create", title, description },
});

export const ASSESSMENT_CASES: readonly AssessmentCase[] = [
	item(
		"investigate",
		"feature",
		"Feature prompts give file and line references",
		"Find the feature drafting prompts that ask the model for file and line references, list them with the exact wording, and propose replacement text. Then hand the list to product for a decision.",
	),
	item(
		"investigate",
		"feature",
		"Which settings pages still use the old toggle",
		"Check which settings pages still use the old toggle component and list them so we can plan the migration.",
	),
	item(
		"investigate",
		"bug",
		"Export job runs twice",
		"The nightly export seems to run twice. Investigate whether the retry policy in code causes it before anyone starts fixing.",
	),
	item(
		"investigate",
		"bug",
		"Two cancel flows can refund the same invoice twice",
		"When an owner deletes a schedule while the client cancels, both paths read a Paid status and both call the refund provider.",
	),
	item(
		"investigate",
		"feature",
		"Where are onboarding emails sent from",
		"Research where the onboarding emails are sent from and which template each one uses; we need this before redesigning them.",
	),
	item(
		"investigate",
		"feature",
		"Endpoints without an organization check",
		"List the API endpoints that load records without checking the caller's organization.",
	),
	item(
		"skip",
		"feature",
		"Decide the price of the team plan",
		"Product to decide the monthly price of the team plan for the launch.",
	),
	item(
		"skip",
		"feature",
		"New logo for the mobile app",
		"Design a new logo for the mobile app in three color variants.",
	),
	item(
		"skip",
		"feature",
		"Retro moves to Fridays",
		"Meeting note: the team agreed to hold the retro on Fridays from next sprint.",
	),
	item(
		"skip",
		"feature",
		"Spring campaign landing page",
		"Create a landing page for the spring campaign with a hero, three feature blocks and a signup form.",
	),
	item(
		"skip",
		"feature",
		"Spanish welcome email",
		"Translate the welcome email into Spanish and send it to the marketing team for review.",
	),
	item(
		"skip",
		"feature",
		"Hire a second designer",
		"Open a position for a second product designer and share the job post.",
	),
];

export interface AssessmentMetrics {
	total: number;
	correct: number;
	accuracy: number;
	/** Of the items scored at or above the threshold, the share labeled "investigate". */
	precision: number;
	/** Of the items labeled "investigate", the share scored at or above the threshold. */
	recall: number;
	/** The cases the classifier got wrong, with their score. */
	misses: { title: string; label: AssessmentLabel; score: number | null }[];
}

/** Judge the classifier's scores (by item index) against the labels. */
export function evaluateAssessments(
	cases: readonly AssessmentCase[],
	scores: ReadonlyMap<number, number>,
	threshold: number,
): AssessmentMetrics {
	let tp = 0;
	let fp = 0;
	let fn = 0;
	let correct = 0;
	const misses: AssessmentMetrics["misses"] = [];
	for (const c of cases) {
		const score = scores.get(c.change.index) ?? null;
		const flagged = score !== null && score >= threshold;
		const right = flagged === (c.label === "investigate");
		if (right) {
			correct++;
		} else {
			misses.push({ title: c.change.title, label: c.label, score });
		}
		if (flagged && c.label === "investigate") {
			tp++;
		} else if (flagged) {
			fp++;
		} else if (c.label === "investigate") {
			fn++;
		}
	}
	const total = cases.length;
	return {
		total,
		correct,
		accuracy: total === 0 ? 0 : correct / total,
		precision: tp + fp === 0 ? 0 : tp / (tp + fp),
		recall: tp + fn === 0 ? 0 : tp / (tp + fn),
		misses,
	};
}
