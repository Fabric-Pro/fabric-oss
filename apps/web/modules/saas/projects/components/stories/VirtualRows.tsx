"use client";

import {
	defaultRangeExtractor,
	elementScroll,
	observeElementOffset,
	observeElementRect,
	observeWindowOffset,
	observeWindowRect,
	type Range,
	useVirtualizer,
	type Virtualizer,
	windowScroll,
} from "@tanstack/react-virtual";
import {
	type CSSProperties,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

/*
 * Renders only the roadmap rows near the viewport. A large roadmap mounts
 * every row on each Layout or Group-by switch; with this, a switch mounts
 * roughly one screen of rows per list, however many items the list holds.
 *
 * Rows stay in normal flow between a top and a bottom padding, so the lists'
 * existing CSS (borders, `:last-child`, flex gaps) and dnd-kit's transforms
 * keep working. Each list (a plain list, a table lane, a board column) has
 * its own virtualizer that shares the page's scroll position through
 * `scrollMargin`. Rows that must not unmount — the one being dragged, the one
 * holding keyboard focus — stay rendered at their place even when scrolled
 * away (positioned absolutely, outside the in-flow window).
 */

type ScrollTarget = HTMLElement | Window;

type RegisteredList = {
	keys: () => readonly string[];
	scrollToIndex: (index: number) => void;
};

/** Lets the roadmap scroll to an item that is not rendered (deep links). */
export class VirtualListRegistry {
	private readonly lists = new Set<RegisteredList>();

	register(list: RegisteredList): () => void {
		this.lists.add(list);
		return () => {
			this.lists.delete(list);
		};
	}

	/** Scrolls the list that holds `key` so its row renders; false if none. */
	reveal(key: string): boolean {
		for (const list of this.lists) {
			const index = list.keys().indexOf(key);
			if (index >= 0) {
				list.scrollToIndex(index);
				return true;
			}
		}
		return false;
	}
}

/** The nearest ancestor that actually scrolls vertically, else the window. */
function findScrollTarget(node: HTMLElement): ScrollTarget {
	let current = node.parentElement;
	while (
		current &&
		current !== document.body &&
		current !== document.documentElement
	) {
		const { overflowY } = window.getComputedStyle(current);
		if (
			(overflowY === "auto" || overflowY === "scroll") &&
			current.scrollHeight > current.clientHeight + 1
		) {
			return current;
		}
		current = current.parentElement;
	}
	return window;
}

/** Distance from the top of the scroll target's content to `node`. */
function offsetWithin(node: HTMLElement, target: ScrollTarget): number {
	const top = node.getBoundingClientRect().top;
	if (!(target instanceof Element)) {
		return top + window.scrollY;
	}
	return top - target.getBoundingClientRect().top + target.scrollTop;
}

export type VirtualRowsProps<T> = {
	items: readonly T[];
	getKey: (item: T) => string;
	/** Expected row height before it is measured. */
	estimateSize: number;
	/** Space between rows (match the list's CSS gap). */
	gap?: number;
	/** Rows rendered beyond each edge of the viewport. */
	overscan?: number;
	/** Keys that stay rendered while scrolled away (the dragged row). */
	pinnedKeys?: ReadonlySet<string>;
	registry?: VirtualListRegistry;
	className?: string;
	/**
	 * Render one row. Pass `measureRef`, `data-index={index}` and
	 * `positionStyle` to the row's root element: the first two measure its real
	 * height; the style places a pinned row that is outside the window.
	 */
	renderItem: (
		item: T,
		index: number,
		measureRef: (node: Element | null) => void,
		positionStyle: CSSProperties | undefined,
	) => ReactNode;
};

export function VirtualRows<T>({
	items,
	getKey,
	estimateSize,
	gap = 0,
	overscan = 8,
	pinnedKeys,
	registry,
	className,
	renderItem,
}: VirtualRowsProps<T>) {
	const containerRef = useRef<HTMLDivElement>(null);
	const [scrollTarget, setScrollTarget] = useState<ScrollTarget | null>(null);
	const [scrollMargin, setScrollMargin] = useState(0);
	const [focusedKey, setFocusedKey] = useState<string | null>(null);

	const keys = useMemo(() => items.map(getKey), [items, getKey]);
	const keysRef = useRef(keys);
	keysRef.current = keys;

	const pinnedIndexes = useMemo(() => {
		const pinned = new Set<number>();
		for (const key of pinnedKeys ?? []) {
			const index = keys.indexOf(key);
			if (index >= 0) {
				pinned.add(index);
			}
		}
		if (focusedKey) {
			const index = keys.indexOf(focusedKey);
			if (index >= 0) {
				pinned.add(index);
			}
		}
		return pinned;
	}, [keys, pinnedKeys, focusedKey]);

	// The in-flow window; pinned rows outside it render absolutely.
	const flowRange = useRef<{ start: number; end: number }>({
		start: 0,
		end: -1,
	});
	const rangeExtractor = useCallback(
		(range: Range) => {
			const indexes = defaultRangeExtractor(range);
			flowRange.current = {
				start: indexes[0] ?? 0,
				end: indexes[indexes.length - 1] ?? -1,
			};
			if (pinnedIndexes.size === 0) {
				return indexes;
			}
			const all = new Set(indexes);
			for (const index of pinnedIndexes) {
				all.add(index);
			}
			return Array.from(all).sort((a, b) => a - b);
		},
		[pinnedIndexes],
	);

	const isWindow = !(scrollTarget instanceof Element);
	// The core is typed for an element; the window variant swaps in its
	// observers and scroll function, which is what useWindowVirtualizer does.
	const virtualizer: Virtualizer<Element, Element> = useVirtualizer<
		Element,
		Element
	>({
		count: items.length,
		getScrollElement: () => scrollTarget as unknown as Element | null,
		estimateSize: () => estimateSize,
		getItemKey: (index) => keys[index] ?? index,
		gap,
		overscan,
		scrollMargin,
		rangeExtractor,
		observeElementRect: isWindow
			? (observeWindowRect as unknown as typeof observeElementRect)
			: observeElementRect,
		observeElementOffset: isWindow
			? (observeWindowOffset as unknown as typeof observeElementOffset)
			: observeElementOffset,
		scrollToFn: isWindow
			? (windowScroll as unknown as typeof elementScroll)
			: elementScroll,
		// On attaching, the virtualizer scrolls its target to this offset;
		// start from where the page already is, so mounting a list (a layout
		// switch, an expanded lane) never jumps the page.
		initialOffset: () => {
			if (typeof window === "undefined") {
				return 0;
			}
			return scrollTarget instanceof Element
				? scrollTarget.scrollTop
				: window.scrollY;
		},
		measureElement: (element, entry) => {
			const box = entry?.borderBoxSize?.[0];
			const size = box
				? box.blockSize
				: element.getBoundingClientRect().height;
			// A row that has not been laid out yet reports 0: keep the estimate
			// rather than collapse it (which would pull in more rows to measure).
			return size > 0 ? Math.round(size) : estimateSize;
		},
		initialRect:
			typeof window === "undefined"
				? undefined
				: { width: window.innerWidth, height: window.innerHeight },
	});

	// Find what scrolls, and where this list starts inside it.
	useLayoutEffect(() => {
		const node = containerRef.current;
		if (!node) {
			return;
		}
		const target = scrollTarget ?? findScrollTarget(node);
		if (target !== scrollTarget) {
			setScrollTarget(target);
		}
		const margin = Math.round(offsetWithin(node, target));
		if (margin !== scrollMargin) {
			setScrollMargin(margin);
		}
	});

	// Lists above this one grow and shrink (lanes collapse, rows measure):
	// re-read this list's start when the page's content resizes.
	useEffect(() => {
		const node = containerRef.current;
		if (!node || !scrollTarget || typeof ResizeObserver === "undefined") {
			return;
		}
		const observed = !(scrollTarget instanceof Element)
			? document.documentElement
			: (scrollTarget.firstElementChild ?? scrollTarget);
		let frame = 0;
		const observer = new ResizeObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const margin = Math.round(offsetWithin(node, scrollTarget));
				setScrollMargin((previous) =>
					previous === margin ? previous : margin,
				);
			});
		});
		observer.observe(observed);
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
		};
	}, [scrollTarget]);

	useEffect(() => {
		if (!registry) {
			return;
		}
		return registry.register({
			keys: () => keysRef.current,
			scrollToIndex: (index) =>
				virtualizer.scrollToIndex(index, { align: "center" }),
		});
	}, [registry, virtualizer]);

	// Keep the focused row mounted so scrolling never drops keyboard focus.
	const onFocusCapture = (event: React.FocusEvent<HTMLDivElement>) => {
		const row = (event.target as Element).closest("[data-index]");
		const index = row ? Number(row.getAttribute("data-index")) : Number.NaN;
		const key = Number.isNaN(index) ? null : (keys[index] ?? null);
		if (key !== focusedKey) {
			setFocusedKey(key);
		}
	};
	const onBlurCapture = (event: React.FocusEvent<HTMLDivElement>) => {
		const next = event.relatedTarget as Node | null;
		if (!next || !event.currentTarget.contains(next)) {
			setFocusedKey(null);
		}
	};

	const virtualItems = virtualizer.getVirtualItems();
	const { start: flowStart, end: flowEnd } = flowRange.current;
	const isInFlow = (index: number) => index >= flowStart && index <= flowEnd;
	const inFlow = virtualItems.filter((item) => isInFlow(item.index));
	const hasPinnedOutside = inFlow.length < virtualItems.length;
	const totalSize = virtualizer.getTotalSize();
	const first = inFlow[0];
	const last = inFlow[inFlow.length - 1];
	const style: CSSProperties = {
		position: hasPinnedOutside ? "relative" : undefined,
		paddingTop: first ? first.start - scrollMargin : 0,
		paddingBottom: last
			? Math.max(0, totalSize - (last.end - scrollMargin))
			: totalSize,
	};

	// One keyed list in index order: a row moving in or out of the window
	// is never re-parented or reordered, so it never remounts (focus stays).
	return (
		<div
			ref={containerRef}
			className={className}
			style={style}
			data-virtual-rows=""
			onFocusCapture={onFocusCapture}
			onBlurCapture={onBlurCapture}
		>
			{virtualItems.map((item) =>
				renderItem(
					items[item.index],
					item.index,
					virtualizer.measureElement,
					isInFlow(item.index)
						? undefined
						: {
								position: "absolute",
								top: item.start - scrollMargin,
								left: 0,
								right: 0,
							},
				),
			)}
		</div>
	);
}
