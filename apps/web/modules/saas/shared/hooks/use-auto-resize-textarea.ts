import { type RefObject, useEffect } from "react";

/**
 * Grows a textarea with its text up to `maxHeight` pixels and only scrolls
 * past that. Without it, a chat composer keeps its default rows and a long
 * prompt scrolls inside a sliver of a box.
 *
 * `maxHeight` should match the textarea's `max-h-*` class. Pass anything that
 * changes what is measured without changing the text — rows, typography, a
 * layout variant — as `layoutKey`, so the textarea is re-measured then too.
 */
export function useAutoResizeTextarea(
	ref: RefObject<HTMLTextAreaElement | null>,
	value: string,
	maxHeight: number,
	layoutKey?: unknown,
) {
	// `value` and `layoutKey` are triggers only: the effect measures the DOM.
	useEffect(() => {
		const el = ref.current;
		if (!el) {
			return;
		}
		measure(el, maxHeight);
	}, [ref, value, maxHeight, layoutKey]);

	// A sidebar opening, zoom or switching orientation reflows unchanged text.
	// Ignore height-only notifications from our own writes.
	useEffect(() => {
		const el = ref.current;
		if (!el || typeof ResizeObserver === "undefined") {
			return;
		}
		let width = el.offsetWidth;
		let frame: number | undefined;
		const observer = new ResizeObserver(([entry]) => {
			if (!entry) {
				return;
			}
			const next =
				entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
			if (next === width) {
				return;
			}
			width = next;
			if (frame !== undefined) {
				cancelAnimationFrame(frame);
			}
			if (width) {
				// Writing the observed element's height during observer delivery can
				// produce a resize loop. Coalesce width changes into the next paint.
				frame = requestAnimationFrame(() => {
					frame = undefined;
					if (ref.current === el) {
						measure(el, maxHeight);
					}
				});
			}
		});
		observer.observe(el, { box: "border-box" });
		return () => {
			observer.disconnect();
			if (frame !== undefined) {
				cancelAnimationFrame(frame);
			}
		};
	}, [ref, maxHeight, layoutKey]);
}

function measure(el: HTMLTextAreaElement, maxHeight: number) {
	el.style.height = "auto";
	const overflows = el.scrollHeight > maxHeight;
	// scrollHeight leaves out the borders, which a border-box height
	// includes; without them a bordered textarea is cut short.
	const borders = el.offsetHeight - el.clientHeight;
	el.style.height = `${(overflows ? maxHeight : el.scrollHeight) + borders}px`;
	el.style.overflowY = overflows ? "auto" : "hidden";
}
