import type { OrchestratorStreamEvent } from "./orchestrator-stream-protocol";

/** Flush text before an event can change the reducer's text-boundary flags. */
export class OrchestratorTextBuffer {
	private pending: string[] = [];
	private messageId = "";
	private lastPaintedId = "";
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly apply: (
			event: OrchestratorStreamEvent,
			id: string,
			preserveContentOnResume?: boolean,
		) => void,
	) {}

	push(
		event: OrchestratorStreamEvent,
		id: string,
		preserveContentOnResume = false,
	): void {
		if (
			event.type !== "text_delta" ||
			(this.messageId && this.messageId !== id)
		) {
			this.flush();
		}
		if (event.type !== "text_delta") {
			this.apply(event, id, preserveContentOnResume);
			return;
		}
		if (!event.content) {
			return;
		}
		this.messageId = id;
		this.pending.push(event.content);
		// Coalesce siblings from the same network read, but let the first
		// batch paint on the next task instead of waiting a full interval.
		this.timer ??= setTimeout(
			() => this.flush(),
			id === this.lastPaintedId ? 24 : 0,
		);
	}

	get pendingText(): string {
		return this.pending.join("");
	}

	flush(): void {
		const content = this.pending.join("");
		const id = this.messageId;
		this.clearPending();
		if (content) {
			this.lastPaintedId = id;
			this.apply({ type: "text_delta", content }, id);
		}
	}

	drop(): void {
		this.lastPaintedId = "";
		this.clearPending();
	}

	private clearPending(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.pending = [];
		this.messageId = "";
	}
}
