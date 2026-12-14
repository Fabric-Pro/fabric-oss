/**
 * The fixed vocabularies of the stateful Overview (Fizzy #2188) mapped to the
 * keys of `projects.overviewRefresh` and to the icons that pair with each
 * state. Static maps rather than `t.has` lookups, so a code the server adds
 * later falls back to generic copy instead of printing a key.
 */

import type {
	OverviewDisplayState,
	OverviewInsufficientContextReason,
} from "@repo/utils/project-overview";
import type { LucideIcon } from "lucide-react";
import {
	CircleDashedIcon,
	CircleDotIcon,
	CircleHelpIcon,
	CompassIcon,
	HistoryIcon,
	SparklesIcon,
	TriangleAlertIcon,
} from "lucide-react";

type BadgeVariant = "info" | "success" | "warning" | "error" | "default";

/**
 * Each state carries its own icon, so two badges stay distinguishable with
 * colour removed; the text label is always rendered beside it.
 */
export const DISPLAY_STATE_VIEW: Record<
	OverviewDisplayState,
	{ icon: LucideIcon; variant: BadgeVariant }
> = {
	AS_IS: { icon: CircleDotIcon, variant: "success" },
	TO_BE: { icon: CompassIcon, variant: "default" },
	RECOMMENDED: { icon: SparklesIcon, variant: "default" },
	CONFLICTING: { icon: TriangleAlertIcon, variant: "error" },
	STALE: { icon: HistoryIcon, variant: "warning" },
	INSUFFICIENT_CONTEXT: { icon: CircleHelpIcon, variant: "warning" },
	NOT_CLASSIFIED: { icon: CircleDashedIcon, variant: "info" },
};

/**
 * `prefix.value` when `value` is one of the codes `list` has copy for, else
 * null, so a caller can try the next rule or fall back to generic copy.
 */
function keyFrom(
	prefix: string,
	list: readonly string[],
	value: string | null | undefined,
): string | null {
	return value != null && list.includes(value) ? `${prefix}.${value}` : null;
}

/** The run failure codes the server writes (a fixed set, never free text). */
const RUN_ERROR_CODES = [
	"LEASE_EXPIRED",
	"WORKFLOW_START_FAILED",
	"PROJECT_UNAVAILABLE",
	"ORGANIZATION_MISMATCH",
	"FEATURE_DISABLED",
	"STARTER_ACCESS_LOST",
	"RETRIEVAL_FAILED",
	"PROVIDER_REFUSED",
	"PROVIDER_ERROR",
	"SECTION_OUTPUT_UNUSABLE",
	"AI_CONFIGURATION",
	"TIMED_OUT",
	"CANCELLED",
	"INTERNAL_ERROR",
	"PROJECT_BUSY",
] as const;

/** The key under `runErrors` for a failed run's code. */
export function runErrorKey(code: string | null | undefined): string {
	return keyFrom("runErrors", RUN_ERROR_CODES, code) ?? "runErrors.fallback";
}

/** A string field an oRPC error carries in `data` (`runId`, `reason`), if any. */
export function errorDataField(error: unknown, name: string): string | null {
	if (typeof error !== "object" || error === null || !("data" in error)) {
		return null;
	}
	const data = (error as { data?: unknown }).data;
	if (typeof data !== "object" || data === null) {
		return null;
	}
	const value = (data as Record<string, unknown>)[name];
	return typeof value === "string" ? value : null;
}

/** The domain code an oRPC error carries in `data.code`, if any. */
export function errorDataCode(error: unknown): string | null {
	return errorDataField(error, "code");
}

/** The HTTP-like status code of an oRPC error (`CONFLICT`, ...), if any. */
export function errorStatusCode(error: unknown): string | null {
	if (typeof error !== "object" || error === null || !("code" in error)) {
		return null;
	}
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : null;
}

/** Why any Overview write is refused: busy, or a project that cannot change. */
const WRITE_REFUSAL_CODES = [
	"OVERVIEW_BUSY",
	"PROJECT_TRASHED",
	"PROJECT_NOT_ACTIVE",
] as const;

const START_ERROR_CODES = [
	"AI_PROVIDER_NOT_CONFIGURED",
	...WRITE_REFUSAL_CODES,
] as const;

/** The key under `startErrors` for a refused Refresh now. */
export function startErrorKey(error: unknown): string {
	const known = keyFrom(
		"startErrors",
		START_ERROR_CODES,
		errorDataCode(error),
	);
	if (known) {
		return known;
	}
	// A trashed or draft project from an older server carries no code.
	if (errorStatusCode(error) === "CONFLICT") {
		return "startErrors.conflict";
	}
	return "startErrors.fallback";
}

const ITEM_ERROR_CODES = [
	"OVERVIEW_ITEM_CHANGED",
	"OVERVIEW_ITEM_NOT_FOUND",
	...WRITE_REFUSAL_CODES,
] as const;

const ITEM_INVALID_REASONS = [
	"empty_label",
	"label_too_long",
	"too_many_entries",
	"goals_too_long",
	"horizon_not_applicable",
	"unknown_classification",
	"unknown_horizon",
] as const;

/** The key under `itemErrors` for a refused item command. */
export function itemErrorKey(error: unknown): string {
	const code = errorDataCode(error);
	if (code === "OVERVIEW_ITEM_INVALID") {
		return (
			keyFrom(
				"itemErrors.invalid",
				ITEM_INVALID_REASONS,
				errorDataField(error, "reason"),
			) ?? "itemErrors.invalid.fallback"
		);
	}
	return (
		keyFrom("itemErrors", ITEM_ERROR_CODES, code) ?? "itemErrors.fallback"
	);
}

/**
 * Where each missing source is set up, and who may act on it. Every reason has
 * an existing destination: the repository settings (which also hold the
 * re-index control, since an outcome names no repository to re-index), the
 * code-search setting, or the context uploader.
 */
export type NoticeDestination = "repository" | "code-search" | "context";

export const INSUFFICIENT_CONTEXT_DESTINATION = {
	"not-connected": "repository",
	"code-search-disabled": "code-search",
	"credentials-expired": "repository",
	"repo-unreachable": "repository",
	"indexing-failed": "repository",
	"no-documents": "context",
} as const satisfies Record<
	OverviewInsufficientContextReason,
	NoticeDestination
>;

/** The i18n key segment of each reason (keys avoid hyphens). */
export const INSUFFICIENT_CONTEXT_REASON_KEY = {
	"not-connected": "notConnected",
	"code-search-disabled": "codeSearchDisabled",
	"credentials-expired": "credentialsExpired",
	"repo-unreachable": "repoUnreachable",
	"indexing-failed": "indexingFailed",
	"no-documents": "noDocuments",
} as const satisfies Record<OverviewInsufficientContextReason, string>;

/** The key under `review.errors` for a refused decide call (an HTTP error). */
export function decideErrorKey(error: unknown): string {
	const known = keyFrom(
		"review.errors",
		WRITE_REFUSAL_CODES,
		errorDataCode(error),
	);
	if (known) {
		return known;
	}
	const status = errorStatusCode(error);
	if (status === "FORBIDDEN") {
		return "review.errors.FORBIDDEN";
	}
	if (status === "CONFLICT") {
		return "review.errors.conflict";
	}
	return "review.errors.fallback";
}

/**
 * The `statusReason` codes the server writes on an outdated recommendation
 * (the decide query and the item writes) and on a superseded one (a later
 * refresh). Plain strings on the wire, so an unknown one gets generic copy.
 */
const STATUS_REASONS = [
	"ITEM_CHANGED",
	"ITEM_REMOVED",
	"BRIEF_CHANGED",
	"ITEM_ALREADY_EXISTS",
	"ITEM_REMOVED_BY_COLUMN_WRITE",
	"SUPERSEDED_BY_NEW_VERDICT",
] as const;

/** The key under `review.reasons` for an outdated or superseded reason. */
export function statusReasonKey(
	status: "OUTDATED" | "SUPERSEDED",
	reason: string | null | undefined,
): string {
	return (
		keyFrom("review.reasons", STATUS_REASONS, reason) ??
		(status === "OUTDATED"
			? "review.reasons.outdatedFallback"
			: "review.reasons.supersededFallback")
	);
}

/** Why the server refused one decision (an `INVALID` outcome). */
const DECISION_INVALID_REASONS = [
	...ITEM_INVALID_REASONS,
	"not_found",
	"duplicate_id",
	"decision_not_applicable",
	"edit_not_applicable",
	"flag_needs_resolution",
	"duplicate_label",
	"empty_brief",
	"brief_too_long",
	"unreadable_recommendation",
	"evidence_restricted",
] as const;

/** The key under `review.invalid` for an `INVALID` outcome's reason. */
export function decisionInvalidKey(reason: string): string {
	return (
		keyFrom("review.invalid", DECISION_INVALID_REASONS, reason) ??
		"review.invalid.fallback"
	);
}
