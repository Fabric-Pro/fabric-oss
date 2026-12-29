import { ChatEventReplayError } from "@repo/database";
import { metricsTracker } from "@repo/observability";
import type { ChatExecutionEvent } from "@repo/temporal";
import { QueryNotRegisteredError } from "@repo/temporal/temporal-client-errors";
import type { ChatEventCursor } from "@repo/utils/chat-event-cursor";
import type { OrchestratorStreamInput } from "../orchestrator-stream-protocol";
import {
	ChatReplayAuthorizationError,
	createServerChatReplay,
	projectChatReplayEvent,
} from "./chat-event-replay";
import { ChatRunAccessError, getAuthorizedChatRun } from "./chat-run-control";

export function isFatalChatReplayError(error: unknown): boolean {
	return (
		error instanceof ChatRunAccessError ||
		(error instanceof ChatReplayAuthorizationError &&
			isFatalChatReplayError(error.cause))
	);
}

/** Replay transport for one response; workflow execution and status polling stay separate. */
export function createChatReplayObserver(input: {
	enabled: boolean;
	turnId?: string;
	executionId: string;
	organizationId: string;
	userId: string;
	after?: ChatEventCursor;
	send: (event: OrchestratorStreamInput) => void;
	isClosed: () => boolean;
	onFailure: (error: unknown) => void;
}) {
	let replay: (() => Promise<void>) | undefined;
	let integrity: (() => Promise<void>) | undefined;
	let stopped = false;
	let wakePending = false;
	let wakeAgain = false;
	let wakeTimer: ReturnType<typeof setTimeout> | undefined;
	let lastPoll = 0;
	let textActiveUntil = 0;
	let firstTextUntil = 0;
	let receivedNotification = false;
	let followText = false;
	let waitingForFirstText = true;
	let integrityChecks = 0;
	let pollPending = false;
	let liveOnly = !input.enabled;
	let notice: OrchestratorStreamInput = { type: "replay_unavailable" };
	let delivered: ChatEventCursor | undefined = input.after;
	let pending: ChatExecutionEvent[] = [];
	const forward = (event: ChatExecutionEvent) => {
		if (
			event.eventCursor &&
			delivered &&
			event.eventCursor.runId === delivered.runId &&
			BigInt(event.eventCursor.sequence) <= BigInt(delivered.sequence)
		) {
			return;
		}
		const projected = projectChatReplayEvent(event);
		if (projected && projected.type !== "replay_unavailable") {
			input.send(projected);
		}
	};
	const degrade = () => {
		if (liveOnly) {
			return;
		}
		liveOnly = true;
		clearTimeout(wakeTimer);
		input.send(notice);
		for (const event of pending) {
			forward(event);
		}
		pending = [];
	};
	const failed = (error: unknown) => {
		if (isFatalChatReplayError(error)) {
			throw error;
		}
		degrade();
	};
	const authorize = () =>
		getAuthorizedChatRun({
			executionId: input.executionId,
			userId: input.userId,
			engine: "orchestrator",
			action: "reattach",
			expectedOrganizationId: input.organizationId,
		});
	function flushTrailing() {
		if (wakePending || pollPending) {
			return;
		}
		const trailing = wakeAgain && pending.length > 0;
		wakeAgain = false;
		// Without notifications, one committed delta earns one more read.
		// Reuse the same clock and serialized cursor drain as live events.
		// An empty read ends the chain until the status poll sees more text.
		const nextBatch = followText && !receivedNotification;
		followText = false;
		if (trailing || nextBatch) {
			wake();
		}
	}
	const wake = (immediate = false) => {
		if (liveOnly || !replay || stopped || input.isClosed()) {
			return;
		}
		if (wakePending || pollPending) {
			wakeAgain = true;
			return;
		}
		// A phase or text-start poll may have just missed the first words.
		// Give that notification one immediate authorized journal read,
		// then keep the normal cadence even if the journal is lagging.
		const firstText =
			waitingForFirstText &&
			pending.some((event) => event.event === "execution.text_delta");
		const delay = 150 - (Date.now() - lastPoll);
		if (!immediate && delay > 0) {
			if (!wakeTimer || firstText) {
				// Coalesce notifications arriving in the same tick.
				clearTimeout(wakeTimer);
				if (firstText) {
					waitingForFirstText = false;
				}
				wakeTimer = setTimeout(
					() => {
						wakeTimer = undefined;
						wake(firstText);
					},
					firstText ? 0 : delay,
				);
			}
			return;
		}
		clearTimeout(wakeTimer);
		wakeTimer = undefined;
		if (firstText) {
			waitingForFirstText = false;
		}
		wakePending = true;
		lastPoll = Date.now();
		void replay()
			.catch((error: unknown) => {
				try {
					failed(error);
				} catch (fatal) {
					input.onFailure(fatal);
				}
			})
			.finally(() => {
				wakePending = false;
				flushTrailing();
			});
	};
	return {
		async initialize() {
			if (liveOnly || !input.turnId) {
				if (input.enabled) {
					degrade();
				}
				return null;
			}
			let authorized: Awaited<ReturnType<typeof authorize>>;
			try {
				authorized = await authorize();
			} catch (error) {
				failed(error);
				return null;
			}
			const runId = authorized.description.runId;
			if (!runId) {
				degrade();
				return authorized;
			}
			const handle = authorized.handle;
			// The first status poll often arrives before the worker has written
			// iteration_start. Give fresh turns a short window at the normal
			// streaming cadence, without scheduling background reads.
			if (!input.after) {
				firstTextUntil = Date.now() + 2000;
			}
			integrity = async () => {
				// A check already underway cannot attest to the final state.
				integrityChecks++;
				let status: unknown;
				try {
					let timer: ReturnType<typeof setTimeout> | undefined;
					try {
						status = await Promise.race([
							handle.query("chatReplayStatus"),
							new Promise<never>((_, reject) => {
								timer = setTimeout(
									() =>
										reject(
											new ChatEventReplayError(
												"Replay query timed out",
											),
										),
									1000,
								);
							}),
						]);
					} finally {
						clearTimeout(timer);
					}
				} catch (error) {
					if (error instanceof QueryNotRegisteredError) {
						notice = {
							type: "replay_unavailable",
							reason: "query_not_registered",
						};
						throw new ChatEventReplayError(
							"Replay query unavailable",
						);
					}
					throw error;
				}

				if (
					!status ||
					typeof status !== "object" ||
					!("version" in status) ||
					status.version !== 1 ||
					!("unavailable" in status) ||
					status.unavailable !== false
				) {
					throw new ChatEventReplayError(
						"Replay output is incomplete. Refresh to check the run's final result.",
					);
				}
			};
			replay = createServerChatReplay({
				scope: {
					turnId: input.turnId,
					executionId: input.executionId,
					organizationId: input.organizationId,
					userId: input.userId,
					runId,
				},
				after: input.after,
				authorize: async () => {
					if ((await authorize()).description.runId !== runId) {
						throw new ChatEventReplayError("Replay run changed");
					}
				},
				validateIntegrity: () => integrity?.() ?? Promise.resolve(),
				send: (event) => {
					if (
						event.type === "text_start" ||
						event.type === "text_delta"
					) {
						textActiveUntil = Date.now() + 1000;
					}
					if (event.type === "text_start" && waitingForFirstText) {
						firstTextUntil = Date.now() + 4000;
					}
					followText = event.type === "text_delta";
					if (followText) {
						waitingForFirstText = false;
					}
					input.send(event);
					delivered = event.eventCursor ?? delivered;
					pending = pending.filter(
						(entry) =>
							!entry.eventCursor ||
							!delivered ||
							entry.eventCursor.runId !== delivered.runId ||
							BigInt(entry.eventCursor.sequence) >
								BigInt(delivered.sequence),
					);
				},
				isClosed: () => input.isClosed() || stopped || liveOnly,
			});
			return authorized;
		},
		onExecutionEvent(event: ChatExecutionEvent): boolean {
			if (liveOnly) {
				if (
					event.eventCursor &&
					delivered &&
					event.eventCursor.runId === delivered.runId &&
					BigInt(event.eventCursor.sequence) <=
						BigInt(delivered.sequence)
				) {
					return true;
				}
				return false;
			}
			if (!event.eventCursor && !event.replayUnavailable) {
				if (projectChatReplayEvent(event)) {
					degrade();
				}
				return false;
			}
			if (event.event === "execution.limit_signal") {
				metricsTracker.trackAiLimitSignal(
					event.data.kind,
					event.data.provider,
				);
			}
			receivedNotification = true;
			pending.push(event);
			if (event.replayUnavailable || pending.length >= 200) {
				degrade();
			} else {
				wake();
			}
			return true;
		},
		async beforeState(terminal: boolean) {
			if (liveOnly) {
				return;
			}
			// Status polling recovers missing notifications and restarts
			// a paused stream. Idle turns continue to back off.
			const now = Date.now();
			const awaitingText =
				waitingForFirstText &&
				!receivedNotification &&
				now < firstTextUntil;
			const interval = awaitingText || now < textActiveUntil ? 150 : 1000;
			if (
				terminal ||
				(!wakePending && !pollPending && now - lastPoll >= interval)
			) {
				clearTimeout(wakeTimer);
				wakeTimer = undefined;
				pollPending = true;
				const priorChecks = integrityChecks;
				try {
					await replay?.();
					if (
						terminal &&
						!liveOnly &&
						priorChecks === integrityChecks
					) {
						await integrity?.();
					}
				} catch (error) {
					failed(error);
				} finally {
					lastPoll = Date.now();
					pollPending = false;
					if (!terminal) {
						flushTrailing();
					}
				}
			}
			if (terminal) {
				clearTimeout(wakeTimer);
				stopped = true;
			}
		},
	};
}
