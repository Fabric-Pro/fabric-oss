/**
 * Why an Overview refresh failed (Fizzy #2188). A failure is never turned into
 * a section outcome: Insufficient Context names a source that is verifiably
 * absent, and an outage is not that.
 *
 * The refresh activity maps `code` to the run's error code and `retryable` to
 * the Temporal retry decision. AI configuration errors (no provider, a usage
 * limit) are not wrapped: they keep their own type, which the activity
 * options already list as non-retryable.
 */

import type { OverviewSection } from "@repo/utils/project-overview";

export const OVERVIEW_REFRESH_ENGINE_ERROR_CODES = [
	/** The project left the organization, was trashed or is not active. */
	"PROJECT_UNAVAILABLE",
	/** Availability or retrieval (including embeddings) failed. */
	"RETRIEVAL_FAILED",
	/** The provider refused the request itself, e.g. the output schema. */
	"PROVIDER_REFUSED",
	/** The provider failed in a way a later attempt may not. */
	"PROVIDER_ERROR",
	/** A section's whole output was unusable after its attempts. */
	"SECTION_OUTPUT_UNUSABLE",
] as const;

export type OverviewRefreshEngineErrorCode =
	(typeof OVERVIEW_REFRESH_ENGINE_ERROR_CODES)[number];

const RETRYABLE: Record<OverviewRefreshEngineErrorCode, boolean> = {
	PROJECT_UNAVAILABLE: false,
	RETRIEVAL_FAILED: true,
	PROVIDER_REFUSED: false,
	PROVIDER_ERROR: true,
	SECTION_OUTPUT_UNUSABLE: true,
};

export class OverviewRefreshEngineError extends Error {
	readonly code: OverviewRefreshEngineErrorCode;
	readonly retryable: boolean;
	/** The section whose call failed, when one did. */
	readonly section: OverviewSection | null;

	constructor(
		code: OverviewRefreshEngineErrorCode,
		message: string,
		options: { cause?: unknown; section?: OverviewSection } = {},
	) {
		super(message, { cause: options.cause });
		this.name = "OverviewRefreshEngineError";
		this.code = code;
		this.retryable = RETRYABLE[code];
		this.section = options.section ?? null;
	}
}
