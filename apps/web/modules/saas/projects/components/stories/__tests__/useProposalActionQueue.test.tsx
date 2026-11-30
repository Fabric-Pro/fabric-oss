/**
 * useProposalActionQueue — Proposal Inbox decisions in the background.
 *
 * Decisions on different proposals run at once; decisions on one proposal
 * run in order, each only once the proposal is back in review (not
 * APPROVED / APPLYING). A decision that waits past the limit is dropped
 * with a notice instead of being sent. Each sender's deferred promise is
 * settled by hand, so the tests assert the queued, running and settled
 * states without real network timing.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ProposalAction,
	useProposalActionQueue,
} from "../useProposalActionQueue";

const POLL_MS = 2_000;

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function renderQueue(
	readStatus: (proposalId: string) => Promise<string | undefined>,
	cachedStatus?: (proposalId: string) => string | undefined,
) {
	const onWaitExpired = vi.fn();
	const hook = renderHook(() =>
		useProposalActionQueue({
			readStatus,
			cachedStatus,
			pollIntervalMs: POLL_MS,
			onWaitExpired,
		}),
	);
	return { ...hook, onWaitExpired };
}

/** Lets every pending promise callback run, without moving the clock. */
async function settle() {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(0);
	});
}

async function advance(ms: number) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

const pending = vi.fn(
	async (_proposalId: string): Promise<string | undefined> => "PENDING",
);

const ALPHA: ProposalAction = {
	proposalId: "proposal_a",
	changeIndex: 0,
	action: "approve",
};
const ALPHA_SECOND: ProposalAction = {
	proposalId: "proposal_a",
	changeIndex: 1,
	action: "approve",
};
const BRAVO: ProposalAction = {
	proposalId: "proposal_b",
	changeIndex: 0,
	action: "reject",
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
	pending.mockClear();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("useProposalActionQueue", () => {
	it("runs decisions on different proposals at the same time", async () => {
		const { result } = renderQueue(pending);
		const alpha = deferred<void>();
		const bravo = deferred<void>();
		const sendAlpha = vi.fn(() => alpha.promise);
		const sendBravo = vi.fn(() => bravo.promise);

		act(() => {
			result.current.enqueue(ALPHA, sendAlpha);
			result.current.enqueue(BRAVO, sendBravo);
		});
		await settle();

		expect(sendAlpha).toHaveBeenCalledOnce();
		expect(sendBravo).toHaveBeenCalledOnce();
		expect(pending).toHaveBeenCalledWith("proposal_a");
		expect(pending).toHaveBeenCalledWith("proposal_b");
		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "running" },
		]);
		expect(result.current.actionsFor("proposal_b")).toEqual([
			{ ...BRAVO, state: "running" },
		]);

		await act(async () => {
			alpha.resolve();
			bravo.resolve();
		});
		await settle();
	});

	it("runs two decisions on the same proposal in order", async () => {
		const { result } = renderQueue(pending);
		const first = deferred<void>();
		const sendFirst = vi.fn(() => first.promise);
		const sendSecond = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, sendFirst);
			result.current.enqueue(ALPHA_SECOND, sendSecond);
		});
		await settle();

		expect(sendFirst).toHaveBeenCalledOnce();
		expect(sendSecond).not.toHaveBeenCalled();
		// The second has not read the status yet: it waits its turn.
		expect(pending).toHaveBeenCalledTimes(1);
		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "running" },
			{ ...ALPHA_SECOND, state: "queued" },
		]);

		await act(async () => {
			first.resolve();
		});
		await settle();

		expect(sendSecond).toHaveBeenCalledOnce();
		// Each decision reads the status before it is sent and once its
		// answer is in, to see that its apply has finished.
		expect(pending).toHaveBeenCalledTimes(4);
		expect(result.current.actionsFor("proposal_a")).toEqual([]);
	});

	it("keeps a decision running while the apply it started runs, then lets the next one go", async () => {
		let status = "PENDING";
		const readStatus = vi.fn(
			async (_proposalId: string): Promise<string | undefined> => status,
		);
		const { result } = renderQueue(readStatus);
		const sendFirst = vi.fn(async () => {
			status = "APPLYING";
		});
		const sendSecond = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, sendFirst);
			result.current.enqueue(ALPHA_SECOND, sendSecond);
		});
		await settle();

		expect(sendFirst).toHaveBeenCalledOnce();
		expect(sendSecond).not.toHaveBeenCalled();
		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "running" },
			{ ...ALPHA_SECOND, state: "queued" },
		]);

		status = "PENDING";
		await advance(POLL_MS);

		expect(sendSecond).toHaveBeenCalledOnce();
		expect(result.current.actionsFor("proposal_a")).toEqual([]);
	});

	it("lets the next decision on a proposal run after an earlier one fails", async () => {
		const { result } = renderQueue(pending);
		const first = deferred<void>();
		const sendSecond = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, () => first.promise);
			result.current.enqueue(ALPHA_SECOND, sendSecond);
		});
		await settle();
		await act(async () => {
			first.reject(new Error("refused"));
		});
		await settle();

		expect(sendSecond).toHaveBeenCalledOnce();
		expect(result.current.actionsFor("proposal_a")).toEqual([]);
	});

	it.each(["APPROVED", "APPLYING"])(
		"waits while the proposal is %s, then sends once it is back in review",
		async (inFlight) => {
			let status = inFlight;
			const readStatus = vi.fn(
				async (_proposalId: string): Promise<string | undefined> =>
					status,
			);
			const { result } = renderQueue(readStatus);
			const send = vi.fn(async () => {});

			act(() => {
				result.current.enqueue(ALPHA, send);
			});
			await settle();

			expect(readStatus).toHaveBeenCalledTimes(1);
			expect(send).not.toHaveBeenCalled();
			expect(result.current.actionsFor("proposal_a")).toEqual([
				{ ...ALPHA, state: "queued" },
			]);

			await advance(POLL_MS);
			expect(readStatus).toHaveBeenCalledTimes(2);
			expect(send).not.toHaveBeenCalled();

			status = "PENDING";
			await advance(POLL_MS);

			// Three reads before the send, and one after its answer.
			expect(readStatus).toHaveBeenCalledTimes(4);
			expect(send).toHaveBeenCalledOnce();
			expect(result.current.actionsFor("proposal_a")).toEqual([]);
		},
	);

	it("drops a second copy of a decision that is still waiting, and takes it again once settled", async () => {
		const { result } = renderQueue(pending);
		const first = deferred<void>();
		const sendFirst = vi.fn(() => first.promise);
		const sendCopy = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, sendFirst);
			result.current.enqueue(ALPHA, sendCopy);
		});
		await settle();

		expect(result.current.actionsFor("proposal_a")).toHaveLength(1);
		await act(async () => {
			first.resolve();
		});
		await settle();

		expect(sendFirst).toHaveBeenCalledOnce();
		expect(sendCopy).not.toHaveBeenCalled();

		const sendAgain = vi.fn(async () => {});
		act(() => {
			result.current.enqueue(ALPHA, sendAgain);
		});
		await settle();
		expect(sendAgain).toHaveBeenCalledOnce();
	});

	it("gives up after 10 minutes of apply without sending, and says so", async () => {
		const applying = vi.fn(
			async (_proposalId: string): Promise<string | undefined> =>
				"APPLYING",
		);
		const { result, onWaitExpired } = renderQueue(applying);
		const send = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, send);
		});
		await settle();
		await advance(9 * 60_000);

		expect(onWaitExpired).not.toHaveBeenCalled();
		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "queued" },
		]);

		await advance(2 * 60_000);

		expect(onWaitExpired).toHaveBeenCalledOnce();
		expect(onWaitExpired).toHaveBeenCalledWith(ALPHA);
		expect(send).not.toHaveBeenCalled();
		expect(result.current.actionsFor("proposal_a")).toEqual([]);
		// It stopped polling.
		const reads = applying.mock.calls.length;
		await advance(10 * POLL_MS);
		expect(applying).toHaveBeenCalledTimes(reads);
	});

	it("sends when the status read fails, and leaves the answer to the server", async () => {
		const unreadable = vi.fn(
			async (_proposalId: string): Promise<string | undefined> => {
				throw new Error("network down");
			},
		);
		const { result, onWaitExpired } = renderQueue(unreadable);
		const send = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, send);
		});
		await settle();

		expect(send).toHaveBeenCalledOnce();
		expect(onWaitExpired).not.toHaveBeenCalled();
	});

	it("shows a decision as queued, then running, then removes it once it answers", async () => {
		const status = deferred<string | undefined>();
		const readStatus = vi.fn(
			(_proposalId: string): Promise<string | undefined> =>
				status.promise,
		);
		const { result } = renderQueue(readStatus);
		const answer = deferred<void>();
		const send = vi.fn(() => answer.promise);

		act(() => {
			result.current.enqueue(ALPHA, send);
		});
		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "queued" },
		]);
		expect(result.current.actionsFor("proposal_b")).toEqual([]);

		await act(async () => {
			status.resolve("PENDING");
		});
		await settle();
		expect(send).toHaveBeenCalledOnce();
		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "running" },
		]);

		await act(async () => {
			answer.resolve();
		});
		await settle();
		expect(result.current.actionsFor("proposal_a")).toEqual([]);
	});

	it("sends the first decision at once when the cached copy shows the proposal in review", async () => {
		const { result } = renderQueue(pending, () => "PENDING");
		const answer = deferred<void>();
		const send = vi.fn(() => answer.promise);

		act(() => {
			result.current.enqueue(ALPHA, send);
		});
		await settle();

		expect(send).toHaveBeenCalledOnce();
		expect(pending).not.toHaveBeenCalled();
		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "running" },
		]);

		await act(async () => {
			answer.resolve();
		});
		await settle();

		// Only the read that waits for the apply the decision started.
		expect(pending).toHaveBeenCalledOnce();
		expect(result.current.actionsFor("proposal_a")).toEqual([]);
	});

	it("asks the server when the cached copy shows an apply in flight", async () => {
		let status = "APPLYING";
		const readStatus = vi.fn(
			async (_proposalId: string): Promise<string | undefined> => status,
		);
		const { result } = renderQueue(readStatus, () => "APPLYING");
		const send = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, send);
		});
		await settle();

		expect(readStatus).toHaveBeenCalledOnce();
		expect(send).not.toHaveBeenCalled();

		status = "PENDING";
		await advance(POLL_MS);

		expect(send).toHaveBeenCalledOnce();
	});

	it("asks the server for a decision queued behind another on the same proposal", async () => {
		const { result } = renderQueue(pending, () => "PENDING");
		const first = deferred<void>();
		const sendSecond = vi.fn(async () => {});

		act(() => {
			result.current.enqueue(ALPHA, () => first.promise);
			result.current.enqueue(ALPHA_SECOND, sendSecond);
		});
		await settle();

		expect(pending).not.toHaveBeenCalled();
		expect(sendSecond).not.toHaveBeenCalled();

		await act(async () => {
			first.resolve();
		});
		await settle();

		// The first decision's wait after its answer, then the second's own
		// read before it is sent, then its wait after its answer.
		expect(sendSecond).toHaveBeenCalledOnce();
		expect(pending).toHaveBeenCalledTimes(3);
	});

	it("keeps a whole-proposal decision apart from an item decision with the same action", async () => {
		const { result } = renderQueue(pending);
		const item = deferred<void>();
		const sendWhole = vi.fn(async () => {});
		const whole: ProposalAction = {
			proposalId: "proposal_a",
			action: "approve",
			itemCount: 2,
		};

		act(() => {
			result.current.enqueue(ALPHA, () => item.promise);
			result.current.enqueue(whole, sendWhole);
		});
		await settle();

		expect(result.current.actionsFor("proposal_a")).toEqual([
			{ ...ALPHA, state: "running" },
			{ ...whole, state: "queued" },
		]);
		await act(async () => {
			item.resolve();
		});
		await settle();
		expect(sendWhole).toHaveBeenCalledOnce();
	});
});
