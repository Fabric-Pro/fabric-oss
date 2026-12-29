"use client";
import { cn } from "@ui/lib";
import { diffLines } from "diff";
import { useLayoutEffect, useMemo, useRef } from "react";
export function ChangePreview({
	before,
	after,
}: {
	before: string;
	after: string;
}) {
	const lines = useMemo(() => {
		// Bound the diff on adversarial or wholesale replacements.
		const parts = diffLines(
			before.replace(/\r\n?/g, "\n"),
			after.replace(/\r\n?/g, "\n"),
			{ maxEditLength: 500 },
		) ?? [
			{ value: before, removed: true, added: false },
			{ value: after, added: true, removed: false },
		];
		return parts
			.filter((part) => part.value.length > 0)
			.flatMap((part) =>
				part.value
					.replace(/\n$/, "")
					.split("\n")
					.map((text) => ({
						text,
						added: part.added,
						removed: part.removed,
					})),
			);
	}, [before, after]);
	const panel = useRef<HTMLPreElement>(null);
	useLayoutEffect(() => {
		const line = panel.current?.querySelector<HTMLElement>("[data-change]");
		const container = panel.current?.parentElement;
		if (line && container) {
			container.scrollTop = Math.max(
				0,
				line.getBoundingClientRect().top -
					container.getBoundingClientRect().top +
					container.scrollTop -
					container.clientHeight * 0.32,
			);
		}
	}, [lines]);
	return (
		<pre
			ref={panel}
			className="whitespace-pre-wrap break-all font-mono text-xs leading-5"
		>
			{lines.map(({ text, added, removed }, index) => (
				<span
					data-change={added || removed ? true : undefined}
					className={cn(
						"block px-3",
						added &&
							"bg-emerald-600/10 text-emerald-900 dark:text-emerald-200",
						removed &&
							"bg-rose-600/10 text-rose-900 dark:text-rose-200",
					)}
					key={index}
				>
					{added ? "+ " : removed ? "− " : "  "}
					{text}
				</span>
			))}
		</pre>
	);
}
