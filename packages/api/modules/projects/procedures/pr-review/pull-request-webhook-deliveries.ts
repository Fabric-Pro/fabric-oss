/**
 * Write the pull-request webhook's delivery log.
 *
 * Best effort by design: the log explains what happened, it is not part of
 * what happens. A failure to write it is logged and never changes the answer
 * the sender gets, so a database blip cannot turn a delivery into a retry.
 */

import {
	completePrReviewWebhookDelivery,
	getProjectQaWebhookConfiguration,
	type PrReviewWebhookOutcome,
	recordPrReviewWebhookDelivery,
} from "@repo/database";
import { logger } from "@repo/logs";
import { runInBackground } from "../../../weave/lib/run-in-background";
import type { AutoReviewOutcome } from "../../lib/pr-review-run";
import type { PullRequestWebhookResult } from "./github-pull-request-webhook";

/** What is known about a delivery when it is recorded. */
export interface DeliveryRecord {
	projectId: string;
	organizationId: string | null;
	userId: string | null;
	provider: string;
	eventType: string;
	deliveryId: string | null;
	repoLabel?: string | null;
	prNumber?: number | null;
	headSha?: string | null;
}

/** Bounded, so a sender cannot fill the column with an arbitrary header. */
const MAX_LABEL_CHARS = 200;

function clip(value: string | null | undefined): string | null {
	if (!value) {
		return null;
	}
	return value.length > MAX_LABEL_CHARS
		? value.slice(0, MAX_LABEL_CHARS)
		: value;
}

/** The outcome an answer stands for: refused, skipped, or malformed. */
function outcomeOf(result: PullRequestWebhookResult): PrReviewWebhookOutcome {
	if (result.handled) {
		return "QUEUED";
	}
	if (result.status === 401) {
		return "REJECTED";
	}
	return result.status === 200 ? "SKIPPED" : "FAILED";
}

async function insert(
	record: DeliveryRecord,
	result: PullRequestWebhookResult,
): Promise<string | null> {
	try {
		const row = await recordPrReviewWebhookDelivery({
			projectId: record.projectId,
			organizationId: record.organizationId,
			userId: record.userId,
			provider: record.provider,
			eventType: clip(record.eventType) ?? "unknown",
			deliveryId: clip(record.deliveryId),
			repoLabel: clip(record.repoLabel),
			prNumber: record.prNumber ?? null,
			headSha: clip(record.headSha),
			outcome: outcomeOf(result),
			reason: result.reason ?? "queued",
			httpStatus: result.status,
		});
		return row.id;
	} catch (error) {
		logger.warn("[pr-review-webhook] could not record a delivery", {
			projectId: record.projectId,
			error: error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}

/** Record a delivery that ends here, and hand its answer back unchanged. */
export async function recordDelivery(
	record: DeliveryRecord,
	result: PullRequestWebhookResult,
): Promise<PullRequestWebhookResult> {
	await insert(record, result);
	return result;
}

/** Record a delivery whose review now runs in the background. */
export async function recordQueuedDelivery(
	record: DeliveryRecord,
	result: PullRequestWebhookResult,
): Promise<string | null> {
	return insert(record, result);
}

/** Why the route's front door refused a delivery before the handler saw it. */
export type RouteRefusalReason =
	| "rate-limited"
	| "payload-too-large"
	| "invalid-json";

/**
 * Log a delivery the route refused before any handler ran: rate-limited,
 * too large, or not JSON. Without this those deliveries never appeared in the
 * project's list, so a sender seeing 429s had nothing to compare against.
 *
 * The same rule as a refused secret: a project with no webhook configured gets
 * no row, because there is nobody to show it to and the project id in the URL
 * is the sender's choice.
 *
 * Scheduled rather than awaited, so the route answers at once even under a
 * flood of 429s, and it never throws into the route (`insert` catches, and the
 * lookup is caught here). A flood costs at most the project's newest 200 rows:
 * the retention cap in `recordPrReviewWebhookDelivery` deletes the rest.
 */
export function recordRouteRefusalDelivery(input: {
	projectId: string;
	provider: "GITHUB" | "AZURE_DEVOPS";
	eventType: string;
	deliveryId: string | null;
	reason: RouteRefusalReason;
	httpStatus: number;
}): void {
	runInBackground(recordRouteRefusal(input));
}

async function recordRouteRefusal(
	input: Parameters<typeof recordRouteRefusalDelivery>[0],
): Promise<void> {
	let config: Awaited<ReturnType<typeof getProjectQaWebhookConfiguration>>;
	try {
		config = await getProjectQaWebhookConfiguration(input.projectId);
	} catch (error) {
		logger.warn("[pr-review-webhook] could not record a refused delivery", {
			projectId: input.projectId,
			error: error instanceof Error ? error.message : String(error),
		});
		return;
	}
	if (!config) {
		return;
	}
	await insert(
		{
			projectId: input.projectId,
			organizationId: config.organizationId ?? null,
			userId: config.userId ?? null,
			provider: input.provider,
			eventType: input.eventType,
			deliveryId: input.deliveryId,
		},
		{ status: input.httpStatus, handled: false, reason: input.reason },
	);
}

type Completion = {
	outcome: "REVIEWED" | "SKIPPED" | "FAILED";
	reason: string;
	detail: string | null;
};

/** What a finished automatic review means for its delivery. */
export function completionOf(outcome: AutoReviewOutcome): Completion {
	if (outcome.ran) {
		if (!outcome.commented) {
			return {
				outcome: "FAILED",
				reason: "comment-failed",
				detail: outcome.error ?? null,
			};
		}
		return {
			outcome: "REVIEWED",
			reason: outcome.lensesSkipped ? "comment-retried" : "reviewed",
			// A lens that failed still leaves a review on the pull request;
			// the comment says which one, and so does this.
			detail: outcome.error ?? null,
		};
	}
	const skipped = outcome.skipped;
	if (skipped === undefined) {
		return {
			outcome: "FAILED",
			reason: "internal-error",
			detail: outcome.error ?? null,
		};
	}
	switch (skipped) {
		case "feature-off":
		case "auto-review-off":
		case "no-lens-enabled":
		case "no-acting-user":
		case "already-reviewed":
			return { outcome: "SKIPPED", reason: skipped, detail: null };
		case "settings-unavailable":
		case "read-failed":
		case "no-diff":
			return {
				outcome: "FAILED",
				reason: skipped,
				detail: outcome.error ?? null,
			};
		default: {
			const unhandled: never = skipped;
			return {
				outcome: "FAILED",
				reason: String(unhandled),
				detail: null,
			};
		}
	}
}

/** Close a queued delivery with what its review did. Never throws. */
export async function recordReviewCompletion(
	projectId: string,
	deliveryId: string | null,
	outcome: AutoReviewOutcome,
): Promise<void> {
	if (!deliveryId) {
		return;
	}
	try {
		await completePrReviewWebhookDelivery({
			id: deliveryId,
			projectId,
			...completionOf(outcome),
			reviewId: outcome.reviewId ?? null,
		});
	} catch (error) {
		logger.warn("[pr-review-webhook] could not complete a delivery", {
			projectId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}
