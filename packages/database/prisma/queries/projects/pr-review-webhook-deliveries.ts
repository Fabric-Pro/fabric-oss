/**
 * The pull-request webhook's own records: what was already reviewed for a head
 * commit, and a log of every delivery with what Fabric did about it.
 *
 * The log answers the question a team asks first when a pull request got no
 * review: did the delivery arrive, and why was it skipped? Without it the only
 * answer was in server logs nobody on the team can read.
 */

import { db, type PrReviewWebhookOutcome } from "../../client";

/** Deliveries kept per project. Older rows are deleted on each insert. */
export const PR_REVIEW_WEBHOOK_DELIVERIES_KEPT = 200;

/** The column is VARCHAR(500); a longer detail is cut rather than refused. */
const DETAIL_MAX_CHARS = 500;

function clipDetail(detail: string | null | undefined): string | null {
	if (!detail) {
		return null;
	}
	return detail.length > DETAIL_MAX_CHARS
		? detail.slice(0, DETAIL_MAX_CHARS)
		: detail;
}

/**
 * What has already been done for this head commit of the pull request: which
 * lenses ran, whether the automatic review already tried the QA lens, and
 * whether the comment was posted. Null when it was never read.
 *
 * Lets a webhook recognise a delivery that changes no code (a vote, a
 * reviewer, a title) before it reads anything from the code host.
 */
export async function findReviewedHead(input: {
	projectId: string;
	provider: string;
	repoOwner: string;
	repoName: string;
	prNumber: number;
	headSha: string;
}): Promise<{
	id: string;
	qaAnalysedAt: Date | null;
	qaAttemptedAt: Date | null;
	architectureAnalysedAt: Date | null;
	posted: boolean;
} | null> {
	const review = await db.pullRequestReview.findUnique({
		where: {
			projectId_provider_repoOwner_repoName_prNumber_headSha: input,
		},
		select: {
			id: true,
			qaAnalysedAt: true,
			qaAttemptedAt: true,
			architectureAnalysedAt: true,
			postedCommentId: true,
		},
	});
	if (!review) {
		return null;
	}
	return {
		id: review.id,
		qaAnalysedAt: review.qaAnalysedAt,
		qaAttemptedAt: review.qaAttemptedAt,
		architectureAnalysedAt: review.architectureAnalysedAt,
		posted: review.postedCommentId !== null,
	};
}

export interface PrReviewWebhookDeliveryInput {
	projectId: string;
	/** Tenant columns, from the project's webhook row (copied from the project). */
	organizationId: string | null;
	userId: string | null;
	provider: string;
	eventType: string;
	deliveryId?: string | null;
	repoLabel?: string | null;
	prNumber?: number | null;
	headSha?: string | null;
	outcome: PrReviewWebhookOutcome;
	reason: string;
	detail?: string | null;
	reviewId?: string | null;
	httpStatus: number;
}

/**
 * Record one delivery, then drop the project's rows beyond the newest
 * {@link PR_REVIEW_WEBHOOK_DELIVERIES_KEPT}. A QUEUED row stays open until the
 * background review completes it; every other outcome is final at once.
 */
export async function recordPrReviewWebhookDelivery(
	input: PrReviewWebhookDeliveryInput,
): Promise<{ id: string }> {
	const row = await db.projectPrReviewWebhookDelivery.create({
		data: {
			projectId: input.projectId,
			organizationId: input.organizationId,
			userId: input.userId,
			provider: input.provider,
			eventType: input.eventType,
			deliveryId: input.deliveryId ?? null,
			repoLabel: input.repoLabel ?? null,
			prNumber: input.prNumber ?? null,
			headSha: input.headSha ?? null,
			outcome: input.outcome,
			reason: input.reason,
			detail: clipDetail(input.detail),
			reviewId: input.reviewId ?? null,
			httpStatus: input.httpStatus,
			completedAt: input.outcome === "QUEUED" ? null : new Date(),
		},
		select: { id: true },
	});

	const stale = await db.projectPrReviewWebhookDelivery.findMany({
		where: { projectId: input.projectId },
		orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
		skip: PR_REVIEW_WEBHOOK_DELIVERIES_KEPT,
		select: { id: true },
	});
	if (stale.length > 0) {
		await db.projectPrReviewWebhookDelivery.deleteMany({
			where: {
				projectId: input.projectId,
				id: { in: stale.map((s) => s.id) },
			},
		});
	}
	return row;
}

/**
 * Close a QUEUED delivery with what the background review did. Scoped by
 * project as well as id, like every other write here.
 */
export async function completePrReviewWebhookDelivery(input: {
	id: string;
	projectId: string;
	outcome: Exclude<PrReviewWebhookOutcome, "QUEUED" | "REJECTED">;
	reason: string;
	detail?: string | null;
	reviewId?: string | null;
}): Promise<void> {
	await db.projectPrReviewWebhookDelivery.updateMany({
		where: { id: input.id, projectId: input.projectId },
		data: {
			outcome: input.outcome,
			reason: input.reason,
			detail: clipDetail(input.detail),
			...(input.reviewId ? { reviewId: input.reviewId } : {}),
			completedAt: new Date(),
		},
	});
}

export interface PrReviewWebhookDeliveryRow {
	id: string;
	provider: string;
	eventType: string;
	deliveryId: string | null;
	repoLabel: string | null;
	prNumber: number | null;
	headSha: string | null;
	outcome: PrReviewWebhookOutcome;
	reason: string;
	detail: string | null;
	reviewId: string | null;
	httpStatus: number;
	receivedAt: Date;
	completedAt: Date | null;
}

/** The project's deliveries, newest first, paged by row id. */
export async function listPrReviewWebhookDeliveries(input: {
	projectId: string;
	limit: number;
	cursor?: string | null;
}): Promise<{
	items: PrReviewWebhookDeliveryRow[];
	nextCursor: string | null;
}> {
	const rows = await db.projectPrReviewWebhookDelivery.findMany({
		where: { projectId: input.projectId },
		orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
		take: input.limit + 1,
		...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
		select: {
			id: true,
			provider: true,
			eventType: true,
			deliveryId: true,
			repoLabel: true,
			prNumber: true,
			headSha: true,
			outcome: true,
			reason: true,
			detail: true,
			reviewId: true,
			httpStatus: true,
			receivedAt: true,
			completedAt: true,
		},
	});
	const hasMore = rows.length > input.limit;
	const items = hasMore ? rows.slice(0, input.limit) : rows;
	return {
		items,
		nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
	};
}
