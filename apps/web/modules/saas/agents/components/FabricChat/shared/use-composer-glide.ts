import { useCallback, useRef } from "react";

// Only a first send moves the draft. Opening a saved chat, returning to
// welcome or restoring history should never play a send animation.
export function useComposerGlide(welcome: boolean, sending: boolean) {
	const origin = useRef<number | null>(null);
	return useCallback(
		(node: HTMLDivElement | null) => {
			if (!node) {
				return;
			}
			const field = node.querySelector<HTMLElement>(
				"[data-chat-composer]",
			);
			const previous = origin.current;
			origin.current = null;
			if (!field) {
				return;
			}
			if (welcome) {
				return () => {
					origin.current = field.getBoundingClientRect().top;
				};
			}
			if (
				!sending ||
				previous === null ||
				typeof node.animate !== "function" ||
				window.matchMedia("(prefers-reduced-motion: reduce)").matches
			) {
				return;
			}

			const dy = previous - field.getBoundingClientRect().top;
			if (dy >= -24) {
				return;
			}
			// The dock is a scroll container. Moving its child clips the first
			// frames and makes the input disappear before it reaches the bottom.
			node.animate(
				[
					{ transform: `translateY(${dy}px)` },
					{ transform: "translateY(0)" },
				],
				{ duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" },
			);
		},
		[welcome, sending],
	);
}
