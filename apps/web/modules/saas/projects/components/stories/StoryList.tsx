"use client";

import { cn } from "@ui/lib";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { RoadmapColumns } from "../../hooks/useRoadmapView";

// The header and data rows share a grid. Below 43rem each item gets
// its own labeled lines rather than requiring horizontal scrolling.
export const STORY_LIST_GRID =
	"grid grid-cols-[3rem_5.625rem_minmax(0,1fr)_5.5rem_9.875rem_4rem_2rem] items-center gap-x-2 px-2.5 @max-[52rem]/stories:gap-x-1 @max-[52rem]/stories:px-1 @max-[43rem]/stories:grid-cols-[3rem_minmax(0,1fr)_auto_2rem]";

export function StoryList({
	columns,
	children,
}: {
	columns?: Partial<RoadmapColumns>;
	children: ReactNode;
}) {
	const t = useTranslations("projects.stories.listRow");
	return (
		<section
			className="@container/stories min-w-0 overflow-x-auto border-b border-border/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
			aria-label={t("items")}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: A labelled scroll region needs keyboard access to overflow columns.
			tabIndex={0}
		>
			<div className="min-w-0">
				<div
					className={cn(
						STORY_LIST_GRID,
						"@max-[43rem]/stories:sr-only border-b border-border/50 py-2.5 text-xs text-muted-foreground",
					)}
				>
					<span className="sr-only">{t("selection")}</span>
					<span className="col-start-2">{t("item")}</span>
					<span>{t("title")}</span>
					<span>{t("priority")}</span>
					<span>{columns?.stage !== false && t("stage")}</span>
					<span>{t("pm")}</span>
					<span className="sr-only">{t("actions")}</span>
				</div>
				{children}
			</div>
		</section>
	);
}
