import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import type { CSSProperties } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VirtualListRegistry, VirtualRows } from "../VirtualRows";

/**
 * jsdom has no layout: rows are stubbed to 64px tall, the viewport to 640px,
 * and the list to start at the top of the page. Scrolling moves the rows'
 * reported positions the way a browser would.
 */
const ROW = 64;
const VIEWPORT = 640;
let scrollY = 0;

function rowTop(element: Element): number {
	const index = Number(element.getAttribute("data-index"));
	return Number.isNaN(index) ? 0 : index * ROW;
}

beforeEach(() => {
	// The virtualizer's scroll-end debounce outlives unmount; fake it so
	// afterEach can drop it before the jsdom window is torn down.
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	scrollY = 0;
	Object.defineProperty(window, "innerHeight", {
		configurable: true,
		value: VIEWPORT,
	});
	Object.defineProperty(window, "scrollY", {
		configurable: true,
		get: () => scrollY,
	});
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		function (this: Element) {
			const isRow = this.hasAttribute("data-index");
			const top = (isRow ? rowTop(this) : 0) - scrollY;
			const height = isRow ? ROW : 0;
			return {
				x: 0,
				y: top,
				left: 0,
				right: 800,
				top,
				bottom: top + height,
				width: 800,
				height,
				toJSON: () => ({}),
			} as DOMRect;
		},
	);
	vi.spyOn(window, "scrollTo").mockImplementation(((
		options: ScrollToOptions,
	) => {
		scrollY = options.top ?? scrollY;
		window.dispatchEvent(new Event("scroll"));
	}) as typeof window.scrollTo);
});

afterEach(() => {
	cleanup();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const items = Array.from({ length: 1000 }, (_, i) => `item_${i}`);

function Row({
	id,
	index,
	measureRef,
	positionStyle,
}: {
	id: string;
	index: number;
	measureRef: (node: Element | null) => void;
	positionStyle?: CSSProperties;
}) {
	return (
		<button
			type="button"
			ref={measureRef}
			data-index={index}
			data-testid={id}
			style={positionStyle}
		>
			{id}
		</button>
	);
}

function List(props: {
	pinnedKeys?: ReadonlySet<string>;
	registry?: VirtualListRegistry;
}) {
	return (
		<VirtualRows
			items={items}
			getKey={(id) => id}
			estimateSize={ROW}
			overscan={4}
			{...props}
			renderItem={(id, index, measureRef, positionStyle) => (
				<Row
					key={id}
					id={id}
					index={index}
					measureRef={measureRef}
					positionStyle={positionStyle}
				/>
			)}
		/>
	);
}

function rendered() {
	return screen.queryAllByRole("button").map((b) => b.textContent);
}

function scrollTo(top: number) {
	act(() => {
		scrollY = top;
		window.dispatchEvent(new Event("scroll"));
	});
}

describe("VirtualRows", () => {
	it("renders one screen of rows plus overscan, not the whole list", () => {
		render(<List />);
		const rows = rendered();
		// 640 / 64 = 10 visible + 4 overscan below.
		expect(rows.length).toBeGreaterThanOrEqual(10);
		expect(rows.length).toBeLessThanOrEqual(16);
		expect(rows[0]).toBe("item_0");
	});

	it("keeps the full height so the page scrolls as before", () => {
		const view = render(<List />);
		const list = view.container.querySelector(
			"[data-virtual-rows]",
		) as HTMLElement;
		const rows = rendered().length;
		const top = Number.parseFloat(list.style.paddingTop || "0");
		const bottom = Number.parseFloat(list.style.paddingBottom);
		expect(top + bottom + rows * ROW).toBe(items.length * ROW);
	});

	it("moves the window with the scroll position", () => {
		render(<List />);
		scrollTo(500 * ROW);
		const rows = rendered();
		expect(rows).toContain("item_505");
		expect(rows).not.toContain("item_0");
		expect(rows.length).toBeLessThanOrEqual(20);
	});

	it("keeps a pinned row (the dragged one) rendered when scrolled away", () => {
		render(<List pinnedKeys={new Set(["item_2"])} />);
		scrollTo(500 * ROW);
		const pinned = screen.getByTestId("item_2");
		expect(pinned).toHaveStyle({ position: "absolute" });
		expect(pinned.style.top).toBe(`${2 * ROW}px`);
	});

	it("keeps keyboard focus on a row scrolled out of the window", () => {
		render(<List />);
		const row = screen.getByTestId("item_3");
		act(() => {
			row.focus();
		});
		scrollTo(500 * ROW);
		// Same node, still focused.
		expect(screen.getByTestId("item_3")).toBe(row);
		expect(row).toHaveFocus();
		fireEvent.blur(row);
	});

	it("mounts at the current scroll position without scrolling the page", () => {
		scrollY = 300 * ROW;
		render(<List />);
		expect(window.scrollTo).not.toHaveBeenCalledWith(
			expect.objectContaining({ top: 0 }),
		);
		expect(rendered()).toContain("item_305");
	});

	it("reveals an off-screen row through the registry", () => {
		const registry = new VirtualListRegistry();
		render(<List registry={registry} />);
		expect(screen.queryByTestId("item_800")).toBeNull();
		act(() => {
			expect(registry.reveal("item_800")).toBe(true);
		});
		expect(screen.getByTestId("item_800")).toBeInTheDocument();
		expect(registry.reveal("missing")).toBe(false);
	});
});
