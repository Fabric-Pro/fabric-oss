"use client";
import { useEffect, useState } from "react";
import { fencedMarkdown } from "./visual-fences";

// Pace only the view. The stream reducer, clipboard and persistence keep
// the actual answer, including the last delta on stop or reconnect.
const unchanged = (text: string) => text;

function nextWords(remaining: string) {
	// Never animate an entire backlog on reattach. Prefer whole words, and
	// leave unbroken strings (including URLs and emoji) intact.
	// Reveal a complete block as one unit. A burst of prose takes bounded
	// steps, even after a slow frame or a large provider delta.
	if (
		remaining.includes("```") ||
		remaining.includes("~~~") ||
		remaining.includes("_Preparing ")
	) {
		return remaining;
	}
	if (remaining.length > 400) {
		const end = remaining.indexOf(" ", Math.ceil(remaining.length / 4));
		return end < 0 ? remaining : remaining.slice(0, end + 1);
	}
	// Spread ordinary bursts over up to twelve word groups. At 30 fps this
	// bridges short gaps between provider packets while keeping words intact.
	const words = remaining.match(/\s*\S+\s*/gu);
	return words?.slice(0, Math.ceil(words.length / 12)).join("") || remaining;
}

export function usePacedMarkdown(
	children: string | undefined,
	streaming = false,
) {
	const text = streaming
		? fencedMarkdown(children ?? "", unchanged, true)
		: (children ?? "");
	const [frame, setFrame] = useState(() => ({
		target: text,
		// Short first chunks, including a resumed reply, need no pacing.
		visible:
			!streaming || text.length > 400 || /^\s*\S+\s+\S+\s*$/u.test(text)
				? text
				: nextWords(text),
	}));
	const { target, visible } = frame;
	if (target !== text || (!streaming && visible !== text)) {
		// Drop the old prefix on retries. A single word that has arrived
		// since the last paint can be shown without scheduling another frame.
		const rest = text.slice(visible.length);
		setFrame({
			target: text,
			visible: !streaming
				? text
				: !visible || !text.startsWith(visible)
					? nextWords(text)
					: /^\s*\S*\s*$/u.test(rest)
						? text
						: visible,
		});
	}
	const waiting = streaming && visible !== target;
	useEffect(() => {
		if (!waiting) {
			return;
		}
		if (
			document.hidden ||
			window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
		) {
			setFrame((current) => ({
				target: current.target,
				visible: current.target,
			}));
			return;
		}
		// An incoming batch updates the target without restarting this clock.
		const timer = window.setTimeout(
			() =>
				setFrame((current) => ({
					target: current.target,
					visible:
						current.visible +
						nextWords(current.target.slice(current.visible.length)),
				})),
			33,
		);
		return () => window.clearTimeout(timer);
	}, [visible, waiting]);
	return visible;
}
