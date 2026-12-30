"use client";

import { cn } from "@ui/lib";
import { lazy, Suspense } from "react";
import type { ResponseProps } from "./response";
import { fencedMarkdown } from "./visual-fences";

const loadMarkdown = () =>
	import("./response").then((module) => ({ default: module.Response }));

// Start downloading the renderer while the model is working. Keep errors
// on the normal lazy render path, which can retry a failed preload.
export function preloadMarkdown() {
	void loadMarkdown().catch(() => undefined);
}
const MarkdownResponse = lazy(loadMarkdown);

// Only scan fences if the Markdown chunk actually suspends.
function LoadingText({ children }: ResponseProps) {
	return children && fencedMarkdown(children, (text) => text, false, true);
}

export function DeferredResponse(props: ResponseProps) {
	return (
		<Suspense
			fallback={
				<div className={cn("whitespace-pre-wrap", props.className)}>
					<LoadingText>{props.children}</LoadingText>
				</div>
			}
		>
			<MarkdownResponse {...props} />
		</Suspense>
	);
}
