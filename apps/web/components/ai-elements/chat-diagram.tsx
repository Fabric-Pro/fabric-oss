"use client";

import {
	Dialog,
	DialogContent,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { Expand } from "lucide-react";
import { useTheme } from "next-themes";
import { memo, useEffect, useId, useState } from "react";
import { withMermaidLock } from "../../modules/saas/projects/lib/mermaid-lock";
import { sanitizeDiagramSvg } from "../../modules/saas/projects/lib/sanitize-diagram-svg";

const beautiful =
	/^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|xychart-beta)\b/i;

async function draw(
	id: string,
	source: string,
	dark: boolean,
	active: () => boolean,
) {
	// No external resources, model-supplied initialization, or interactive directives.
	if (
		source.length > 12000 ||
		source.split(/[;\n]/).length > 200 ||
		/%%\s*\{|^---|<\/?[a-z][^>]*>|(?:^|[;\n])\s*(?:click|links?|callback)\b|(?:https?:|javascript:|data:|url\s*\()/i.test(
			source,
		)
	) {
		return "";
	}
	const code = source.replace(/^\s*%%[^\n]*/gm, "").trim();
	if (!code) {
		return "";
	}
	if (beautiful.test(code)) {
		const { renderMermaidSVG, THEMES } = await import("beautiful-mermaid");
		if (!active()) {
			return "";
		}
		try {
			const palette = THEMES[dark ? "github-dark" : "github-light"];
			const svg = renderMermaidSVG(
				code.replace(/^\s*accTitle\s*:.*$/gim, ""),
				{
					...palette,
					// The default hairlines disappear on the chat card surface.
					line: palette.muted,
					border: palette.muted,
					transparent: true,
				},
			);
			if (svg.includes("<text")) {
				return sanitizeDiagramSvg(svg);
			}
		} catch {
			// Valid native Mermaid syntax can extend the lightweight renderer.
		}
	}
	const { default: mermaid } = await import("mermaid");
	return withMermaidLock(async () => {
		if (!active()) {
			return "";
		}
		const previous = mermaid.mermaidAPI.getSiteConfig();
		try {
			mermaid.initialize({
				startOnLoad: false,
				securityLevel: "strict",
				htmlLabels: false,
				flowchart: { htmlLabels: false },
				theme: dark ? "dark" : "default",
				maxEdges: 200,
				suppressErrorRendering: true,
			});
			const { svg } = await mermaid.render(id, code);
			return sanitizeDiagramSvg(svg);
		} finally {
			mermaid.initialize(previous);
		}
	});
}

export const ChatDiagram = memo(function ChatDiagram({
	code,
}: {
	code: string;
}) {
	const { resolvedTheme } = useTheme();
	const id = useId();
	const dark =
		resolvedTheme === "dark" ||
		(!resolvedTheme &&
			typeof document !== "undefined" &&
			document.documentElement.classList.contains("dark"));
	const [image, setImage] = useState<string>();
	useEffect(() => {
		let active = true;
		void draw(
			`stella-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`,
			code.trim(),
			dark,
			() => active,
		)
			.then((svg) => {
				// An image also isolates IDs and styles across diagrams and the chat.
				if (active) {
					setImage(
						svg
							? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
							: "",
					);
				}
			})
			.catch(() => {
				if (active) {
					setImage("");
				}
			});
		return () => {
			active = false;
		};
	}, [id, code, dark]);
	const alt =
		code.match(/^\s*(?:accTitle\s*:|title\s+)\s*(.+)$/im)?.[1] ??
		"Mermaid diagram";
	return (
		<figure className="my-4 min-w-0 rounded-lg border bg-card p-3">
			{image === undefined ? (
				<output className="text-muted-foreground text-sm">
					Drawing diagram…
				</output>
			) : image ? (
				<Dialog>
					<DialogTrigger asChild>
						<button
							type="button"
							aria-label={`Expand ${alt}`}
							className="group relative flex w-full justify-center rounded-md pt-6 focus-visible:ring-2 focus-visible:ring-ring"
						>
							{/* biome-ignore lint/performance/noImgElement: Sanitized, in-memory SVG must stay local to this browser. */}
							<img
								alt={alt}
								aria-describedby={`${id}-source`}
								src={image}
								className="max-h-96 max-w-full object-contain"
							/>
							<Expand
								aria-hidden
								className="absolute right-1 top-1 size-4 text-muted-foreground group-hover:text-foreground"
							/>
						</button>
					</DialogTrigger>
					<DialogContent className="max-w-[94vw] sm:max-w-[94vw]">
						<DialogTitle>{alt}</DialogTitle>
						<div className="max-h-[78vh] overflow-auto">
							{/* biome-ignore lint/performance/noImgElement: Sanitized, in-memory SVG must stay local to this browser. */}
							<img
								alt={alt}
								aria-describedby={`${id}-source`}
								src={image}
								className="mx-auto min-w-[max(100%,40rem)] max-w-none"
							/>
						</div>
					</DialogContent>
				</Dialog>
			) : (
				<p className="text-sm text-muted-foreground">
					Couldn’t draw this diagram. The source is available below.
				</p>
			)}
			<details open={image === ""} className="mt-2 text-sm">
				<summary className="cursor-pointer text-muted-foreground hover:text-foreground">
					Diagram source
				</summary>
				<pre className="mt-2 overflow-x-auto p-2 text-xs">
					<code id={`${id}-source`}>{code}</code>
				</pre>
			</details>
		</figure>
	);
});
