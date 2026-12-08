import { afterEach, describe, expect, it, vi } from "vitest";
import { fitSecondaryLine, RowFitScheduler, runFitNow } from "../secondary-fit";

/**
 * A roadmap row's second line with fixed geometry: `budget` px wide, holding
 * track / tags / flags groups of the given widths. jsdom has no layout, so
 * widths are stubbed per element; inline style writes mark layout dirty and a
 * later read counts as a forced layout, as in a browser.
 */
const layout = { forced: 0, dirty: false };

function stubRead<T>(value: T): T {
	if (layout.dirty) {
		layout.forced += 1;
		layout.dirty = false;
	}
	return value;
}

function rect(left: number, width: number): DOMRect {
	return {
		x: left,
		y: 0,
		left,
		right: left + width,
		top: 0,
		bottom: 20,
		width,
		height: 20,
		toJSON: () => ({}),
	} as DOMRect;
}

function trackStyleWrites(element: HTMLElement) {
	const style = element.style;
	for (const prop of ["display", "maxWidth", "visibility"] as const) {
		let value = style[prop];
		Object.defineProperty(style, prop, {
			configurable: true,
			get: () => value,
			set: (next: string) => {
				layout.dirty = true;
				value = next;
			},
		});
	}
}

function buildLine(budget: number) {
	const line = document.createElement("div");
	Object.defineProperty(line, "clientWidth", {
		configurable: true,
		get: () => stubRead(budget),
	});
	const group = (kind: string, width: number, text: string) => {
		const el = document.createElement("span");
		el.dataset.secondaryKind = kind;
		el.textContent = text;
		el.getBoundingClientRect = () =>
			stubRead(rect(0, el.style.display === "none" ? 0 : width));
		trackStyleWrites(el);
		line.append(el);
		return el;
	};
	group("track", 90, "Track: Spike");
	const tags = group("tags", 120, "");
	const full = document.createElement("span");
	full.dataset.tagsFull = "";
	full.textContent = "area:example";
	const compact = document.createElement("button");
	compact.dataset.tagsCompact = "";
	compact.textContent = "1 tag";
	compact.getBoundingClientRect = () => stubRead(rect(0, 40));
	trackStyleWrites(full);
	trackStyleWrites(compact);
	tags.append(full, compact);
	const flags = group("flags", 100, "");
	const chip = document.createElement("span");
	chip.textContent = "Needs More Info";
	chip.getBoundingClientRect = () => stubRead(rect(0, 100));
	trackStyleWrites(chip);
	flags.append(chip);
	const summary = document.createElement("button");
	summary.dataset.overflowSummary = "";
	trackStyleWrites(summary);
	line.append(summary);
	return line;
}

function snapshot(line: HTMLElement) {
	return Array.from(line.querySelectorAll<HTMLElement>("*")).map((el) => [
		el.style.display,
		el.style.maxWidth,
		el.style.visibility,
	]);
}

afterEach(() => {
	layout.forced = 0;
	layout.dirty = false;
	vi.unstubAllGlobals();
});

describe("secondary-line fitting", () => {
	it("hides by importance the same way batched or alone", async () => {
		const alone = Array.from({ length: 3 }, () => buildLine(230));
		const batched = Array.from({ length: 3 }, () => buildLine(230));
		const aloneLabels: string[][] = [];
		const batchedLabels: string[][] = [];
		for (const line of alone) {
			runFitNow(() =>
				fitSecondaryLine(line, (labels) => aloneLabels.push(labels)),
			);
		}
		const scheduler = new RowFitScheduler();
		for (const line of batched) {
			scheduler.schedule(line, () =>
				fitSecondaryLine(line, (labels) => batchedLabels.push(labels)),
			);
		}
		await Promise.resolve();
		expect(batchedLabels).toEqual(aloneLabels);
		expect(batched.map(snapshot)).toEqual(alone.map(snapshot));
		// At 230px the tags group is the first to go.
		expect(aloneLabels[0]).toContain("area:example1 tag");
	});

	it("costs a few forced layouts per batch instead of several per row", async () => {
		const rows = 50;
		const alone = Array.from({ length: rows }, () => buildLine(230));
		layout.forced = 0;
		for (const line of alone) {
			runFitNow(() => fitSecondaryLine(line, () => undefined));
		}
		const aloneForced = layout.forced;

		const batched = Array.from({ length: rows }, () => buildLine(230));
		layout.forced = 0;
		layout.dirty = false;
		const scheduler = new RowFitScheduler();
		for (const line of batched) {
			scheduler.schedule(line, () =>
				fitSecondaryLine(line, () => undefined),
			);
		}
		await Promise.resolve();
		expect(aloneForced).toBeGreaterThanOrEqual(rows * 3);
		expect(layout.forced).toBeLessThanOrEqual(5);
	});

	it("skips the initial resize observation and refits on a real resize", () => {
		let deliver: ResizeObserverCallback = () => undefined;
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(callback: ResizeObserverCallback) {
					deliver = callback;
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
		const scheduler = new RowFitScheduler();
		const line = buildLine(230);
		const job = vi.fn(() => fitSecondaryLine(line, () => undefined));
		const stop = scheduler.observe(line, [line], job);
		const entries = [{ target: line } as ResizeObserverEntry];
		deliver(entries, {} as ResizeObserver);
		expect(job).not.toHaveBeenCalled();
		deliver(entries, {} as ResizeObserver);
		expect(job).toHaveBeenCalledTimes(1);
		stop();
		deliver(entries, {} as ResizeObserver);
		expect(job).toHaveBeenCalledTimes(1);
	});

	it("keeps only the latest pending pass per row", async () => {
		const scheduler = new RowFitScheduler();
		const line = buildLine(230);
		const first = vi.fn(() => fitSecondaryLine(line, () => undefined));
		const second = vi.fn(() => fitSecondaryLine(line, () => undefined));
		scheduler.schedule(line, first);
		scheduler.schedule(line, second);
		await Promise.resolve();
		expect(first).not.toHaveBeenCalled();
		expect(second).toHaveBeenCalledTimes(1);
	});
});
