/**
 * Proposal Inbox decisions run in the background: in order within one
 * proposal, independently across proposals. The server claims a whole
 * proposal while one of its items applies (an update keeps it claimed until
 * its apply and PM sync finish), so a decision on that proposal waits until
 * the proposal is back in review. A decision on another proposal starts at
 * once. Each decision shows on its own row as queued or running.
 */

import { useCallback, useRef, useState } from "react";
import { isApplyInFlight } from "./proposal-status";

/** One decision the reviewer made: on an item, or on the whole proposal. */
export type ProposalAction = {
	proposalId: string;
	/** Absent for Approve all / Reject all. */
	changeIndex?: number;
	action: "approve" | "reject";
	/** Items an Approve all covers, for its "Approved N of M" summary. */
	itemCount?: number;
};

export type ProposalActionState = ProposalAction & {
	/** Waiting behind the proposal's apply or an earlier decision, or sent. */
	state: "queued" | "running";
};

/** How long a queued decision waits for its proposal's apply to finish. */
const APPLY_WAIT_LIMIT_MS = 10 * 60_000;

function actionKey(action: ProposalAction): string {
	return `${action.proposalId}:${action.changeIndex ?? "all"}:${action.action}`;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function useProposalActionQueue(params: {
	/** The proposal's status as the server has it now. */
	readStatus: (proposalId: string) => Promise<string | undefined>;
	/**
	 * The status the client already holds, if any. When it shows the
	 * proposal in review, the first decision on it is sent without asking
	 * the server first; the server still refuses a claim that lost a race.
	 */
	cachedStatus?: (proposalId: string) => string | undefined;
	pollIntervalMs: number;
	/** The proposal was still being applied when the wait limit ran out. */
	onWaitExpired: (action: ProposalAction) => void;
}) {
	const { readStatus, cachedStatus, pollIntervalMs, onWaitExpired } = params;
	const [actions, setActions] = useState<ProposalActionState[]>([]);
	const keys = useRef(new Set<string>());
	const chains = useRef(new Map<string, Promise<void>>());

	// True once the proposal can be claimed again; false when its apply is
	// still running at the wait limit. A failed read lets the server decide.
	const waitUntilInReview = useCallback(
		async (proposalId: string): Promise<boolean> => {
			const deadline = Date.now() + APPLY_WAIT_LIMIT_MS;
			for (;;) {
				const status = await readStatus(proposalId).catch(
					() => undefined,
				);
				if (!isApplyInFlight(status)) {
					return true;
				}
				if (Date.now() > deadline) {
					return false;
				}
				await sleep(pollIntervalMs);
			}
		},
		[readStatus, pollIntervalMs],
	);

	/**
	 * Send the decision after every earlier one on the same proposal, once
	 * the proposal is back in review. The sender reports its own outcome.
	 */
	const enqueue = useCallback(
		(action: ProposalAction, send: () => Promise<unknown>) => {
			const key = actionKey(action);
			if (keys.current.has(key)) {
				return;
			}
			keys.current.add(key);
			setActions((prev) => [...prev, { ...action, state: "queued" }]);
			// A decision behind another one on the same proposal always asks
			// the server: the client's copy predates the earlier decision.
			const first = !chains.current.has(action.proposalId);
			const cached = cachedStatus?.(action.proposalId);
			const inReviewNow =
				first && cached !== undefined && !isApplyInFlight(cached);
			const run = async () => {
				try {
					if (
						!inReviewNow &&
						!(await waitUntilInReview(action.proposalId))
					) {
						onWaitExpired(action);
						return;
					}
					setActions((prev) =>
						prev.map((a) =>
							actionKey(a) === key
								? { ...a, state: "running" }
								: a,
						),
					);
					await send();
					// An update is applied by a workflow after the answer: the
					// decision stays running, its item not decidable again,
					// until the proposal is back in review or has left it.
					await waitUntilInReview(action.proposalId);
				} catch {
					// The sender's mutation has already reported the failure.
				} finally {
					keys.current.delete(key);
					setActions((prev) =>
						prev.filter((a) => actionKey(a) !== key),
					);
				}
			};
			const next = (
				chains.current.get(action.proposalId) ?? Promise.resolve()
			).then(run);
			chains.current.set(action.proposalId, next);
			void next.then(() => {
				if (chains.current.get(action.proposalId) === next) {
					chains.current.delete(action.proposalId);
				}
			});
		},
		[waitUntilInReview, cachedStatus, onWaitExpired],
	);

	const actionsFor = useCallback(
		(proposalId: string): ProposalActionState[] =>
			actions.filter((a) => a.proposalId === proposalId),
		[actions],
	);

	return { enqueue, actionsFor };
}
