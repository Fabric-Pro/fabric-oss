/** What taking a project row lock needs of a transaction client. */
export interface ProjectRowLockClient {
	$queryRaw: (
		strings: TemplateStringsArray,
		...values: unknown[]
	) => Promise<unknown>;
}

/** What bounding a transaction's lock wait needs of a transaction client. */
interface LockTimeoutClient {
	$executeRaw: (
		strings: TemplateStringsArray,
		...values: unknown[]
	) => Promise<unknown>;
}

/**
 * Bound how long the open transaction waits for any lock (Fizzy #2188): sets
 * `lock_timeout` for this transaction only. A wait past it fails with
 * Postgres code 55P03, which {@link isLockNotAvailableError} recognises.
 */
export async function setLockTimeout(
	tx: LockTimeoutClient,
	ms: number,
): Promise<void> {
	await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${ms}ms`}, true)`;
}

/**
 * Take the bare project row lock inside an already-open transaction
 * (Fizzy #2188). Returns whether the row exists.
 *
 * Bare: it checks neither the project's status nor whether it is trashed, so a
 * writer that never refused a project does not start to. No-key-update
 * strength, so inserts of the project's child rows, whose foreign keys take a
 * key-share lock on this row, are not blocked while it is held.
 *
 * Bound the wait with {@link setLockTimeout} before calling; a wait past it
 * fails with Postgres code 55P03, which {@link isLockNotAvailableError}
 * recognises.
 */
export async function lockProjectRowBare(
	tx: ProjectRowLockClient,
	projectId: string,
): Promise<boolean> {
	const rows =
		await tx.$queryRaw`SELECT id FROM "project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
	return Array.isArray(rows) && rows.length > 0;
}

const LOCK_NOT_AVAILABLE = "55P03";

/**
 * Did Postgres refuse a row lock because `lock_timeout` ran out (55P03
 * lock_not_available)? Through the driver adapter the code arrives on a
 * Prisma known-request error (P2010 for raw queries, other codes for model
 * queries) as `meta.driverAdapterError.cause.code`; the message fallback
 * covers a wrapper that keeps only the text.
 */
export function isLockNotAvailableError(error: unknown): boolean {
	if (!error || typeof error !== "object") {
		return false;
	}
	const candidate = error as {
		code?: unknown;
		message?: unknown;
		meta?: {
			code?: unknown;
			driverAdapterError?: { cause?: { code?: unknown } };
		};
	};
	if (
		candidate.code === LOCK_NOT_AVAILABLE ||
		candidate.meta?.code === LOCK_NOT_AVAILABLE ||
		candidate.meta?.driverAdapterError?.cause?.code === LOCK_NOT_AVAILABLE
	) {
		return true;
	}
	return (
		typeof candidate.message === "string" &&
		/\b55P03\b|canceling statement due to lock timeout/.test(
			candidate.message,
		)
	);
}
