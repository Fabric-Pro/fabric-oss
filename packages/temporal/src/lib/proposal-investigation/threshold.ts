/**
 * Which items a pre-investigation run investigates by itself: the project's
 * threshold, and its switch for the automatic run. Kept apart from the
 * engine so activities can read it without loading the agent.
 */

/** A threshold no score reaches: items are scored, none is investigated. */
export const INVESTIGATE_NONE_THRESHOLD = 101;

/**
 * The threshold a run applies. An automatic run on a project with the
 * automatic switch off scores the items (so each shows its score and a
 * button) and investigates none; a person's request keeps the threshold.
 */
export function effectiveThreshold(
	project:
		| {
				preInvestigateThreshold?: number | null;
				preInvestigateAuto?: boolean | null;
		  }
		| null
		| undefined,
	automatic: boolean,
): number | undefined {
	if (automatic && project?.preInvestigateAuto === false) {
		return INVESTIGATE_NONE_THRESHOLD;
	}
	return project?.preInvestigateThreshold ?? undefined;
}
