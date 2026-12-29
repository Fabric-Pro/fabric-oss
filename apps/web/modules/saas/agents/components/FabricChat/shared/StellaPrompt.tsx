"use client";

import { readStarterDraft } from "@saas/prompts/lib/prompt-starters";
import { SparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { Button } from "@ui/components/button";
import { useMemo, useState } from "react";
import { DeferredResponse } from "../../../../../../components/ai-elements/deferred-response";

export function StellaReplyLabel() {
	return (
		<div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
			<SparklesIcon className="size-4 shrink-0" />
			Stella
		</div>
	);
}

// Avoid parsing a long prompt twice (or leaving hidden, focusable links).
export function StellaPrompt({
	children,
	pending = false,
}: {
	children: string;
	pending?: boolean;
}) {
	const [expanded, setExpanded] = useState(false);
	const draft = useMemo(() => readStarterDraft(children), [children]);
	const long = children.length > 420 || children.split("\n", 9).length > 8;
	if (pending && !draft) {
		return <p className="whitespace-pre-wrap text-sm">{children}</p>;
	}
	if (!long && !draft) {
		return <DeferredResponse>{children}</DeferredResponse>;
	}
	const preview = draft?.notes ?? children;
	return (
		<>
			{expanded ? (
				<DeferredResponse>{children}</DeferredResponse>
			) : (
				<div className="space-y-1 text-sm">
					{draft && (
						<p className="font-medium">{draft.starter.name}</p>
					)}
					{preview && (
						<p className="line-clamp-4 whitespace-pre-wrap leading-6 [overflow-wrap:anywhere]">
							{preview.slice(0, 420).trimEnd()}
							{preview.length > 420 ? "…" : ""}
						</p>
					)}
				</div>
			)}
			<Button
				variant="ghost"
				size="sm"
				className="h-7 self-start px-1 text-xs"
				aria-expanded={expanded}
				onClick={() => setExpanded(!expanded)}
			>
				{expanded ? "Show less" : "Show full prompt"}
			</Button>
		</>
	);
}
