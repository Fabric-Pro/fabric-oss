/**
 * Fabric Loop runs as the web app reads them: the snapshot the workflow keeps
 * in `providerMetadata.loop`, and the plan answers recorded as
 * `loop_decision` events. Both are read defensively (stored JSON).
 */

export interface LoopRunView {
	id: string;
	status: string;
	providerMetadata?: unknown;
	events?: Array<{ eventType: string; payloadJson?: unknown }> | null;
}

/** An answer not sent within this is dropped by the workflow (and the API). */
const LOOP_DECISION_TTL_MS = 15 * 60_000;

export interface LoopSnapshotView {
	state: string | null;
	unmet: string[];
	/** The item's criteria (the whole plan's, when it has no parts). */
	criteria: string[];
	checkpoint: { id: string; stage: string } | null;
	risk: string | null;
	fileScope: string[];
	parts: Array<{ title: string; criteria: string[] }>;
	part: number | null;
	unreachable: boolean;
}

type LoopDecisionState = "queued" | "sent" | "stale" | "refused" | "expired";

export interface LoopDecisionView {
	state: LoopDecisionState;
	decision: "approve" | "revise" | "reject";
	checkpoint: string;
	reason: string | null;
	createdAt: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function strings(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((entry): entry is string => typeof entry === "string")
		: [];
}

export function loopSnapshotOf(metadata: unknown): LoopSnapshotView | null {
	const loop = record(record(metadata)?.loop);
	if (!loop) {
		return null;
	}
	const checkpoint = record(loop.checkpoint);
	return {
		state: typeof loop.state === "string" ? loop.state : null,
		unmet: strings(loop.unmet),
		criteria: Array.isArray(loop.criteria)
			? loop.criteria.flatMap((entry) => {
					if (typeof entry === "string") {
						return [entry];
					}
					const text = record(entry)?.text;
					return typeof text === "string" ? [text] : [];
				})
			: [],
		checkpoint:
			checkpoint && typeof checkpoint.id === "string"
				? {
						id: checkpoint.id,
						stage:
							typeof checkpoint.stage === "string"
								? checkpoint.stage
								: "",
					}
				: null,
		risk: typeof loop.risk === "string" ? loop.risk : null,
		fileScope: strings(loop.fileScope),
		parts: Array.isArray(loop.parts)
			? loop.parts.flatMap((part) => {
					const entry = record(part);
					return entry && typeof entry.title === "string"
						? [
								{
									title: entry.title,
									criteria: strings(entry.criteria),
								},
							]
						: [];
				})
			: [],
		part: typeof loop.part === "number" ? loop.part : null,
		unreachable: loop.unreachable === true,
	};
}

const STATES = new Set(["queued", "sent", "stale", "refused", "expired"]);
const DECISIONS = new Set(["approve", "revise", "reject"]);

/**
 * The newest answer recorded for a checkpoint, or null. A queued answer
 * older than the TTL (or with no readable time) reads as expired: it will
 * never be sent, and a new answer is accepted.
 */
export function latestLoopDecision(
	events: LoopRunView["events"],
	checkpointId: string,
	nowMs: number = Date.now(),
): LoopDecisionView | null {
	let latest: LoopDecisionView | null = null;
	for (const event of events ?? []) {
		if (event.eventType !== "loop_decision") {
			continue;
		}
		const payload = record(event.payloadJson);
		if (
			!payload ||
			payload.checkpoint !== checkpointId ||
			!STATES.has(String(payload.state)) ||
			!DECISIONS.has(String(payload.decision))
		) {
			continue;
		}
		const createdAt =
			typeof payload.createdAt === "string" ? payload.createdAt : null;
		if (latest && (createdAt ?? "") < (latest.createdAt ?? "")) {
			continue;
		}
		latest = {
			state: payload.state as LoopDecisionState,
			decision: payload.decision as LoopDecisionView["decision"],
			checkpoint: checkpointId,
			reason: typeof payload.reason === "string" ? payload.reason : null,
			createdAt,
		};
	}
	if (latest?.state === "queued") {
		const at = Date.parse(latest.createdAt ?? "");
		if (!Number.isFinite(at) || nowMs - at > LOOP_DECISION_TTL_MS) {
			return { ...latest, state: "expired" };
		}
	}
	return latest;
}

/**
 * The id for an answer: the same answer retried keeps its id (the server
 * replays it); a different answer gets a new one.
 */
export function answerIdFor(
	previous: { id: string; key: string } | null,
	key: string,
	newId: () => string,
): { id: string; key: string } {
	return previous && previous.key === key ? previous : { id: newId(), key };
}
