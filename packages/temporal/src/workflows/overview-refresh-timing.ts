/**
 * Budgets of the Overview refresh workflow (Fizzy #2188). Plain numbers, so
 * workflow code, activities and tests share them without runtime imports.
 *
 * Every activity's worst case (attempts × start-to-close, plus backoff capped
 * at its maximum interval) fits inside the workflow's execution timeout:
 * generate 20 min 10 s, complete 6 min, fail 3 min, 29 min 10 s of 30 min.
 * The API sets the timeout from `OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS` in
 * `@repo/database`; the run's lease (35 min)
 * is longer still, so an expired run never has a live workflow.
 */

/** The generating activity: model calls for up to five sections. */
export const OVERVIEW_REFRESH_GENERATE = {
	startToCloseMs: 10 * 60 * 1000,
	/** The activity's own deadline, inside start-to-close. */
	deadlineMs: 9 * 60 * 1000,
	heartbeatMs: 60 * 1000,
	maximumAttempts: 2,
	initialIntervalMs: 10 * 1000,
} as const;

/**
 * The completing activity: one database transaction, bounded at 10 s, behind a
 * 5 s wait for the project lock. Many attempts with a capped backoff, so a
 * project kept busy by other writes for minutes still completes.
 */
export const OVERVIEW_REFRESH_COMPLETE = {
	startToCloseMs: 30 * 1000,
	maximumAttempts: 8,
	initialIntervalMs: 2 * 1000,
	maximumIntervalMs: 30 * 1000,
} as const;

/** The failing activity: one conditional update. */
export const OVERVIEW_REFRESH_FAIL = {
	startToCloseMs: 30 * 1000,
	maximumAttempts: 5,
	initialIntervalMs: 2 * 1000,
} as const;
