"use client";

import { readProjectEvidence } from "@saas/prompts/lib/project-evidence";
import { readStarterDraft } from "@saas/prompts/lib/prompt-starters";
import { Button } from "@ui/components/button";
import { BookOpenText, ChevronDown } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { DeferredResponse } from "../../../../../../components/ai-elements/deferred-response";
import { ProjectEvidence } from "./ProjectEvidence";

export function StellaReplyLabel() {
	return <span className="sr-only">Stella</span>;
}

// Avoid parsing a long prompt twice (or leaving hidden, focusable links).
export function StellaPrompt({
	children,
	pending = false,
}: {
	children: string;
	pending?: boolean;
}) {
	const starterId = useId();
	const [expanded, setExpanded] = useState(false);
	const draft = useMemo(() => readStarterDraft(children), [children]);
	const project = useMemo(() => readProjectEvidence(children), [children]);
	if (project) {
		return (
			<div className="min-w-0 space-y-1">
				<p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
					{project.notes}
				</p>
				<ProjectEvidence data={project.evidence} />
			</div>
		);
	}
	const long = children.length > 420 || children.split("\n", 9).length > 8;
	if (pending && !draft) {
		return <p className="whitespace-pre-wrap text-sm">{children}</p>;
	}
	if (!long && !draft) {
		return <DeferredResponse>{children}</DeferredResponse>;
	}
	const preview = draft?.notes ?? children;
	return (
		<div className="min-w-0 space-y-1">
			{draft && (
				<button
					type="button"
					aria-expanded={expanded}
					aria-describedby={starterId}
					aria-label={expanded ? "Show less" : "Show full prompt"}
					title={expanded ? "Show less" : "Show full prompt"}
					onClick={() => setExpanded(!expanded)}
					className="flex min-h-6 max-w-full items-center gap-1.5 rounded-md text-left text-xs font-normal text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
				>
					<BookOpenText aria-hidden className="size-3.5 shrink-0" />
					<span id={starterId}>{draft.starter.name}</span>
					<ChevronDown
						aria-hidden
						className={
							expanded ? "size-3.5 rotate-180" : "size-3.5"
						}
					/>
				</button>
			)}
			{expanded ? (
				<DeferredResponse>{children}</DeferredResponse>
			) : (
				preview && (
					<p className="line-clamp-4 whitespace-pre-wrap leading-6 [overflow-wrap:anywhere]">
						{preview.slice(0, 420)}
						{preview.length > 420 ? "…" : ""}
					</p>
				)
			)}
			{!draft && (
				<Button
					variant="ghost"
					size="sm"
					className="h-7 px-1 text-xs font-normal text-muted-foreground"
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
				>
					{expanded ? "Show less" : "Show full prompt"}
				</Button>
			)}
		</div>
	);
}
