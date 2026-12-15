"use client";

/**
 * Deciding Overview recommendations from the review panel (Fizzy #2188).
 *
 * One decide call carries explicit ids and answers one typed outcome per id.
 * The page keeps what the server answered, never what it hoped for:
 *
 *  - a decided id (applied, rejected, kept, removed, outdated, superseded or
 *    already decided) is remembered with a snapshot of the recommendation as
 *    it was shown, so its card can say what the server did after the reread
 *    Overview no longer lists it;
 *  - a refused id (`INVALID`) is remembered with its reason only: the card
 *    goes back to the server's value with its actions;
 *  - an HTTP error (busy, trashed, forbidden) records nothing and says why in
 *    a toast.
 *
 * Every call ends by rereading the Overview, `projects.get` and readiness,
 * whatever it answered. The state lives in the shape section, above the
 * foldable block, so folding the block does not forget it; a newly completed
 * refresh does.
 */

import type {
	OverviewDecideOutput,
	OverviewRecommendationView,
} from "@repo/api/modules/projects/lib/overview/view-schema";
import {
	OVERVIEW_DECISION_MAX_IDS,
	type OverviewClassification,
} from "@repo/utils/project-overview";
import { orpcClient } from "@shared/lib/orpc-client";
import { useTranslations } from "next-intl";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { decideErrorKey } from "./overview-copy";
import type { OverviewDecisionInput } from "./overview-review-shared";

type DecisionResult = OverviewDecideOutput["results"][number];

/** An outcome after which the recommendation is no longer undecided. */
export type OverviewSettledResult = Exclude<
	DecisionResult,
	{ outcome: "INVALID" }
>;

export type OverviewSettledRecommendation = {
	/** The recommendation as the reviewer saw it when deciding. */
	recommendation: OverviewRecommendationView;
	/** What the reviewer asked for, to word the outcome against it. */
	input: OverviewDecisionRequest["input"];
	/** The flagged item's classification when it was decided, if known. */
	targetClassification?: OverviewClassification;
	result: OverviewSettledResult;
};

/** One decision to send: the recommendation and what was decided. */
export type OverviewDecisionRequest = {
	recommendation: OverviewRecommendationView;
	input: OverviewDecisionInput;
	/**
	 * The flagged item's classification as the reviewer saw it: a text flag
	 * applied to an As Is item may land it as To Be (Fizzy #2188), and only
	 * this tells the outcome so after the reread Overview moved on.
	 */
	targetClassification?: OverviewClassification;
};

/** What a call came to, per id the caller asked about. */
export type OverviewDecideSummary = {
	/** Ids the server decided, in request order. */
	settled: OverviewSettledRecommendation[];
	/** Ids the server refused, with the reason. */
	refused: Array<{ recommendationId: string; reason: string }>;
	/** Whether a chunk failed with an HTTP error. */
	failed: boolean;
};

export function useOverviewDecisions({
	projectId,
	lastRunId,
	invalidate,
}: {
	projectId: string;
	/** The last completed refresh; a new one clears what this session saw. */
	lastRunId: string | null | undefined;
	invalidate: () => Promise<void> | void;
}) {
	const t = useTranslations("projects.overviewRefresh");
	const [settled, setSettled] = useState<
		ReadonlyMap<string, OverviewSettledRecommendation>
	>(new Map());
	const [refused, setRefused] = useState<ReadonlyMap<string, string>>(
		new Map(),
	);
	const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
	// Rereads after a decision still running: until one lands, the page holds
	// item revisions the decision moved.
	const [rereading, setRereading] = useState(0);

	// A refresh that completed after these decisions starts a new review.
	const [runId, setRunId] = useState(lastRunId);
	// The review a decide call answers into, read after its awaits: a call
	// that a newly completed refresh overtook records nothing.
	const currentRunId = useRef(lastRunId);
	if (runId !== lastRunId) {
		currentRunId.current = lastRunId;
		setRunId(lastRunId);
		setSettled(new Map());
		setRefused(new Map());
	}

	const decide = useCallback(
		async (
			requests: readonly OverviewDecisionRequest[],
		): Promise<OverviewDecideSummary> => {
			const summary: OverviewDecideSummary = {
				settled: [],
				refused: [],
				failed: false,
			};
			if (requests.length === 0) {
				return summary;
			}
			const ids = requests.map((request) => request.recommendation.id);
			const startedFor = currentRunId.current;
			setPending((current) => new Set([...current, ...ids]));
			setRefused((current) => {
				const next = new Map(current);
				for (const id of ids) {
					next.delete(id);
				}
				return next;
			});
			try {
				for (
					let start = 0;
					start < requests.length;
					start += OVERVIEW_DECISION_MAX_IDS
				) {
					const chunk = requests.slice(
						start,
						start + OVERVIEW_DECISION_MAX_IDS,
					);
					const byId = new Map(
						chunk.map((request) => [
							request.recommendation.id,
							request,
						]),
					);
					const output =
						await orpcClient.projects.overview.decideRecommendations(
							{
								projectId,
								decisions: chunk.map((request) => ({
									recommendationId: request.recommendation.id,
									...request.input,
								})),
							},
						);
					const chunkSettled: OverviewSettledRecommendation[] = [];
					const chunkRefused: OverviewDecideSummary["refused"] = [];
					for (const result of output.results) {
						const request = byId.get(result.recommendationId);
						if (!request) {
							continue;
						}
						if (result.outcome === "INVALID") {
							chunkRefused.push({
								recommendationId: result.recommendationId,
								reason: result.reason,
							});
						} else {
							chunkSettled.push({ ...request, result });
						}
					}
					summary.settled.push(...chunkSettled);
					summary.refused.push(...chunkRefused);
					if (currentRunId.current !== startedFor) {
						continue;
					}
					setSettled((current) => {
						const next = new Map(current);
						for (const entry of chunkSettled) {
							next.set(entry.recommendation.id, entry);
						}
						return next;
					});
					setRefused((current) => {
						const next = new Map(current);
						for (const entry of chunkRefused) {
							next.set(entry.recommendationId, entry.reason);
						}
						return next;
					});
				}
			} catch (error) {
				summary.failed = true;
				toast.error(t(decideErrorKey(error)));
			} finally {
				setPending((current) => {
					const next = new Set(current);
					for (const id of ids) {
						next.delete(id);
					}
					return next;
				});
				setRereading((count) => count + 1);
				try {
					await invalidate();
				} finally {
					setRereading((count) => count - 1);
				}
			}
			return summary;
		},
		[projectId, invalidate, t],
	);

	return {
		decide,
		settled,
		refused,
		/** Whether a decision of this session settled any recommendation. */
		decidedInSession: settled.size > 0,
		isPending: pending.size > 0,
		/**
		 * A decision is in flight or its reread has not landed: item commands
		 * would send revisions it may have moved.
		 */
		settling: pending.size > 0 || rereading > 0,
	};
}

export type OverviewDecisions = ReturnType<typeof useOverviewDecisions>;
