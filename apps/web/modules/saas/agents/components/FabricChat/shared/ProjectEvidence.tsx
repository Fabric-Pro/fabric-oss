"use client";

import type { Evidence } from "@saas/prompts/lib/project-evidence";
import { Button } from "@ui/components/button";
import { ChevronDown, Files, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

// Excerpts are untrusted plain text. Mount them only on demand, including
// in history where there may be dozens of messages with long excerpts.
export function ProjectEvidence({
	data,
	controls,
}: {
	data: Evidence;
	controls?: {
		disabled: boolean;
		tooLong: boolean;
		remove: () => void;
		editPrompt: () => void;
	};
}) {
	const t = useTranslations("contextBrief");
	const s = useTranslations("projects.contexts.selection");
	const [expanded, setExpanded] = useState(false);
	const id = useId();
	const [showRaw, setShowRaw] = useState(false);
	return (
		<div className="min-w-0 text-sm" data-project-evidence="">
			<div className="flex w-fit max-w-full items-center rounded-lg bg-muted">
				<button
					type="button"
					aria-expanded={expanded}
					aria-controls={id}
					onClick={() => {
						setShowRaw(false);
						setExpanded(!expanded);
					}}
					className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-safe:transition-colors"
				>
					<Files aria-hidden className="size-3.5 shrink-0" />
					<span className="shrink-0">
						{t("sourceCount", { count: data.references.length })}
					</span>
					{data.references.length === 1 && (
						<span className="truncate font-medium text-foreground">
							{data.references[0]?.title}
						</span>
					)}
					<ChevronDown
						aria-hidden
						className={
							expanded
								? "size-3.5 shrink-0 rotate-180"
								: "size-3.5 shrink-0"
						}
					/>
				</button>
				{controls && (
					<Button
						type="button"
						size="icon"
						variant="ghost"
						disabled={controls.disabled}
						aria-label={t("removeEvidence")}
						title={t("removeEvidence")}
						className="size-8 shrink-0 rounded-lg text-muted-foreground"
						onClick={controls.remove}
					>
						<X aria-hidden className="size-3.5" />
					</Button>
				)}
			</div>
			<div id={id} hidden={!expanded}>
				{expanded && (
					<div className="max-h-48 space-y-3 overflow-y-auto overscroll-contain px-2 py-2 text-xs font-normal leading-5 [overflow-wrap:anywhere]">
						{data.brief && (
							<div>
								<p className="font-medium">{t("task")}</p>
								<p className="whitespace-pre-wrap">
									{data.brief}
								</p>
							</div>
						)}
						{data.references.map((r) => (
							<div key={r.citation}>
								<p className="font-medium">
									[{r.citation}] {r.title}
								</p>
								<p className="text-muted-foreground">
									{r.focusMatched === false
										? s("focusMiss")
										: r.semanticMatch
											? s("semanticHit")
											: r.focusMatched
												? s("focusHit")
												: r.truncated
													? s("excerpt")
													: s("complete")}
									{" · "}
									{s("revision")} {r.revision.slice(0, 12)}
								</p>
								{r.excerpt && (
									<p className="mt-1 whitespace-pre-wrap text-sm">
										{r.excerpt}
									</p>
								)}
							</div>
						))}
						<details
							open={showRaw}
							onToggle={(event) =>
								setShowRaw(event.currentTarget.open)
							}
						>
							<summary className="cursor-pointer rounded py-1 text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">
								{t("viewEvidence")}
							</summary>
							{showRaw && (
								<p className="whitespace-pre-wrap">
									{data.suffix}
								</p>
							)}
						</details>
					</div>
				)}
				{controls && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="text-xs font-normal"
						disabled={controls.disabled}
						onClick={controls.editPrompt}
					>
						{t("editPrompt")}
					</Button>
				)}
			</div>
			{controls?.tooLong && (
				<p role="alert" className="px-2 text-xs text-highlight-ink">
					{t("shortenQuestion")}
				</p>
			)}
		</div>
	);
}
