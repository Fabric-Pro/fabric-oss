/**
 * The structured output of one Overview list-section call (Fizzy #2188).
 *
 * Deliberately small and flat: every field is required and nothing is
 * nullable, so the emitted JSON Schema has no union at all. A provider refuses
 * a schema with too many union-typed parameters before any repair can run
 * (`docs/solutions/integration-issues/a-bigger-structured-output-schema-can-be-refused-before-repair-runs.md`).
 * "No value" is a sentinel member of an enum instead (`NONE`, `UNCHANGED`) or
 * an empty array, and the engine maps it to null.
 *
 * The stored shapes (`overviewProposedValueSchema`, `overviewFlagDetailSchema`)
 * are never handed to the model: they carry optional fields and discriminated
 * unions. The engine maps this output onto them and validates in code.
 *
 * A change here changes what every provider receives; the engine test pins
 * the emitted JSON Schema in a committed snapshot.
 */

import { OVERVIEW_PROJECT_TYPES } from "@repo/database/src/project-overview-rules";
import {
	OVERVIEW_GOAL_HORIZONS,
	type OverviewItemSection,
} from "@repo/utils/project-overview";
import { z } from "zod";

function labelSchema(section: OverviewItemSection) {
	return section === "projectTypes"
		? z.enum(OVERVIEW_PROJECT_TYPES)
		: z.string();
}

const sourcesSchema = z
	.array(z.string())
	.describe("Ids of the sources this rests on, e.g. S3. Never invent one.");

/** The output schema of the call for `section`. */
export function overviewSectionOutputSchema(section: OverviewItemSection) {
	const goals = section === "goals";
	const label = labelSchema(section);

	const verdict = z.object({
		item: z.string().describe("The existing item's id, e.g. I2."),
		verdict: z.enum([
			"NO_CHANGE",
			"UPDATE",
			"FLAG_STALE",
			"FLAG_CONFLICTING",
		]),
		conflict: goals
			? z.enum(["NONE", "TEXT", "CLASSIFICATION", "HORIZON"])
			: z.enum(["NONE", "TEXT", "CLASSIFICATION"]),
		labels: z
			.array(label)
			.describe(
				"UPDATE: the new label(s). A TEXT flag: the suggested label. Otherwise empty.",
			),
		classification: z.enum(["UNCHANGED", "AS_IS", "TO_BE"]),
		...(goals
			? { horizon: z.enum(["UNCHANGED", ...OVERVIEW_GOAL_HORIZONS]) }
			: {}),
		rationale: z.string(),
		confidence: z.number().describe("0 to 1."),
		sources: sourcesSchema,
	});

	const addition = z.object({
		label,
		classification: z.enum(["AS_IS", "TO_BE"]),
		...(goals ? { horizon: z.enum(OVERVIEW_GOAL_HORIZONS) } : {}),
		rationale: z.string(),
		confidence: z.number().describe("0 to 1."),
		sources: sourcesSchema,
	});

	return z.object({
		verdicts: z.array(verdict),
		additions: z.array(addition),
	});
}

/** The parsed output, typed loosely enough for every section's schema. */
export interface OverviewSectionModelOutput {
	verdicts: Array<{
		item: string;
		verdict: "NO_CHANGE" | "UPDATE" | "FLAG_STALE" | "FLAG_CONFLICTING";
		conflict: "NONE" | "TEXT" | "CLASSIFICATION" | "HORIZON";
		labels: string[];
		classification: "UNCHANGED" | "AS_IS" | "TO_BE";
		horizon?: string;
		rationale: string;
		confidence: number;
		sources: string[];
	}>;
	additions: Array<{
		label: string;
		classification: "AS_IS" | "TO_BE";
		horizon?: string;
		rationale: string;
		confidence: number;
		sources: string[];
	}>;
}
