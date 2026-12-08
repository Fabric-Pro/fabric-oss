import {
	type SecondaryKind,
	selectSecondaryMetadata,
} from "./secondary-overflow";

/**
 * Fits a roadmap row's second line (track, flags, tags, source, activity) to
 * the width it has: hides whole groups by importance, collapses tags to a
 * count, clips flag chips, and reports the names of what it hid.
 *
 * The work alternates layout READS and style WRITES. Done row by row, every
 * read after the previous row's writes forces the browser to recalculate
 * layout synchronously — thousands of forced layouts when a Layout or Group-by
 * switch remounts a large roadmap. So the pass is a generator that yields at
 * every read/write boundary: a single row runs it straight through (same order
 * as before), and a {@link RowFitScheduler} steps every pending row in lockstep —
 * all rows' reads, then all rows' writes — so one batch costs a handful of
 * layouts however many rows it holds.
 *
 * Segments always alternate read, write, read, … (empty segments keep rows
 * aligned), starting with a read.
 */
export function* fitSecondaryLine(
	line: HTMLElement,
	onHidden: (labels: string[]) => void,
): Generator<void, void, void> {
	// R: the width budget.
	const budget = line.clientWidth;
	if (budget <= 0) {
		return;
	}
	const groups = Array.from(
		line.querySelectorAll<HTMLElement>("[data-secondary-kind]"),
	);
	// Groups with a compact form (tags, each category): the full badges in
	// `[data-tags-full]`, a count in `[data-tags-compact]`.
	const collapsible = groups.flatMap((group) => {
		const full = group.querySelector<HTMLElement>("[data-tags-full]");
		const compact = group.querySelector<HTMLElement>("[data-tags-compact]");
		return full && compact ? [{ group, full, compact }] : [];
	});
	yield;

	// W: reset, and show the compact tag count to measure it.
	for (const group of groups) {
		group.style.display = "";
		group.style.maxWidth = "";
		for (const chip of Array.from(group.children) as HTMLElement[]) {
			chip.style.visibility = "";
		}
	}
	for (const { full, compact } of collapsible) {
		full.style.display = "none";
		compact.style.display = "inline-flex";
	}
	yield;

	// R: compact widths.
	const compactWidths = new Map(
		collapsible.map(({ group, compact }) => [
			group,
			compact.getBoundingClientRect().width,
		]),
	);
	yield;

	// W: back to the full badges for the group measurements.
	for (const { full, compact } of collapsible) {
		full.style.display = "";
		compact.style.display = "none";
	}
	yield;

	// R: every group's width.
	const measurements = groups
		.map((group) => ({
			kind: group.dataset.secondaryKind as SecondaryKind,
			width: group.getBoundingClientRect().width,
			compactWidth: compactWidths.get(group),
		}))
		.filter((item) => item.width > 0);
	const { hidden, compact: collapsed } = selectSecondaryMetadata(
		measurements,
		budget,
	);
	yield;

	// W: hide groups by importance; collapse tags and categories; cap the
	// flags width.
	const labels: string[] = [];
	for (const group of groups) {
		const kind = group.dataset.secondaryKind as SecondaryKind;
		if (hidden.has(kind)) {
			labels.push(
				group.dataset.secondaryLabel || group.textContent?.trim() || "",
			);
		}
		group.style.display = hidden.has(kind) ? "none" : "";
	}
	for (const { group, full, compact } of collapsible) {
		const isCollapsed = collapsed.has(
			group.dataset.secondaryKind as SecondaryKind,
		);
		full.style.display = isCollapsed ? "none" : "";
		compact.style.display = isCollapsed ? "inline-flex" : "none";
	}
	const flags = groups.find(
		(group) => group.dataset.secondaryKind === "flags",
	);
	const chips = flags
		? (Array.from(flags.children) as HTMLElement[]).filter(
				(chip) => !chip.hasAttribute("data-loading-spinner"),
			)
		: [];
	const capFlags = (reserveSummary: boolean) => {
		if (flags) {
			flags.style.maxWidth = `${Math.max(0, budget - (reserveSummary ? 32 : 0))}px`;
		}
	};
	const readClipped = () => {
		if (!flags) {
			return [];
		}
		const edge = flags.getBoundingClientRect().right;
		return chips.filter(
			(chip) => chip.getBoundingClientRect().right > edge + 1,
		);
	};
	capFlags(labels.length > 0);
	yield;

	// R: which flag chips the cap clips.
	let clipped = readClipped();
	const reserveRetry = labels.length === 0 && clipped.length > 0;
	yield;

	// W: nothing else hidden but flags clip — reserve the "+N" affordance.
	if (reserveRetry) {
		capFlags(true);
	}
	yield;

	// R: re-read the clipping with the reserve in place.
	if (reserveRetry) {
		clipped = readClipped();
	}
	yield;

	// W: hide the clipped chips and show the "+N" summary when needed.
	// Policy selection protects flags; clipping reserves the final affordance
	// before collecting names of chips outside the line.
	for (const chip of clipped) {
		chip.style.visibility = "hidden";
		labels.push(
			chip.getAttribute("aria-label") || chip.textContent?.trim() || "",
		);
	}
	const summary = line.querySelector<HTMLElement>("[data-overflow-summary]");
	if (summary) {
		summary.style.display = labels.length ? "inline-flex" : "none";
	}
	onHidden(labels);
}

type FitJob = () => Generator<void, void, void>;

/** Run one row's fit straight through (no batching). */
export function runFitNow(job: FitJob): void {
	const steps = job();
	while (!steps.next().done) {
		// Each step is one read or write segment.
	}
}

/**
 * Batches fit passes across rows. `schedule` queues a row (latest wins per
 * key) and flushes on a microtask, so every row a React commit mounts or
 * updates is fitted in one lockstep pass. One shared ResizeObserver replaces
 * one observer per row; its callback batches the rows whose size changed.
 */
export class RowFitScheduler {
	private readonly pending = new Map<object, FitJob>();
	private flushQueued = false;
	private observer: ResizeObserver | null = null;
	private readonly onResize = new Map<Element, object>();
	private readonly skipFirst = new WeakSet<Element>();

	schedule(key: object, job: FitJob): void {
		this.pending.set(key, job);
		if (!this.flushQueued) {
			this.flushQueued = true;
			queueMicrotask(() => this.flush());
		}
	}

	flush(): void {
		this.flushQueued = false;
		if (this.pending.size === 0) {
			return;
		}
		const jobs = Array.from(this.pending.values());
		this.pending.clear();
		let active = jobs.map((job) => job());
		while (active.length > 0) {
			active = active.filter((steps) => !steps.next().done);
		}
	}

	/**
	 * Refit `key` when any target resizes. The fit that runs on mount already
	 * measured the current size, so each target's initial observation (which
	 * every ResizeObserver delivers once) is skipped rather than repeated.
	 */
	observe(key: object, targets: Element[], job: FitJob): () => void {
		if (typeof ResizeObserver === "undefined") {
			return () => undefined;
		}
		if (!this.observer) {
			this.observer = new ResizeObserver((entries) => {
				for (const entry of entries) {
					if (this.skipFirst.has(entry.target)) {
						this.skipFirst.delete(entry.target);
						continue;
					}
					const owner = this.onResize.get(entry.target);
					const ownerJob = owner
						? this.resizeJobs.get(owner)
						: undefined;
					if (owner && ownerJob) {
						this.pending.set(owner, ownerJob);
					}
				}
				this.flush();
			});
		}
		this.resizeJobs.set(key, job);
		for (const target of targets) {
			this.onResize.set(target, key);
			this.skipFirst.add(target);
			this.observer.observe(target);
		}
		return () => {
			this.resizeJobs.delete(key);
			this.pending.delete(key);
			for (const target of targets) {
				if (this.onResize.get(target) === key) {
					this.onResize.delete(target);
					this.skipFirst.delete(target);
					this.observer?.unobserve(target);
				}
			}
		};
	}

	private readonly resizeJobs = new Map<object, FitJob>();
}
