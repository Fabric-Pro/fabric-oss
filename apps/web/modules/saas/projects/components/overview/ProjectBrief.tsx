"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import type { TabId } from "@saas/projects/lib/project-tabs";
import { deliveredPullRequest } from "@saas/projects/lib/stories/delivered-pull-request";
import { buildStoryDetailsRoute } from "@saas/projects/lib/stories/routes";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { ArrowRightIcon, GitPullRequestIcon } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { STATUS_CONFIG } from "../decisions/constants";

type Props = {
	projectId: string;
	organizationId: string;
	showWork: boolean;
	showDecisions: boolean;
	navigate: (tab: TabId) => void;
};

export function ProjectBrief({
	projectId,
	organizationId,
	showWork,
	showDecisions,
	navigate,
}: Props) {
	const { basePath } = useOrganizationContext();
	const t = useTranslations("projectBrief");
	const format = useFormatter();
	const input = { projectId, organizationId };
	// Share the Roadmap cache and select only the most recently changed items.
	const work = useQuery({
		...orpc.projects.stories.board.queryOptions({ input }),
		enabled: showWork,
		retry: false,
		staleTime: 30000,
		select: selectRecentWork,
	});
	const decisions = useQuery({
		...orpc.projects.architectureDecisions.list.queryOptions({
			input: { ...input, limit: 3 },
		}),
		enabled: showDecisions,
		retry: false,
		staleTime: 30000,
	});
	const empty = "py-3 text-sm leading-6 text-muted-foreground";
	const header =
		"flex items-center justify-between gap-2 border-b border-border pb-1";
	const action = "gap-1 text-xs text-muted-foreground";
	return (
		<div
			className={
				showWork && showDecisions
					? "grid gap-5 @3xl/brief:grid-cols-5 @3xl/brief:gap-10"
					: "grid"
			}
		>
			{showWork && (
				<section
					aria-label={t("recent")}
					className="min-w-0 @3xl/brief:col-span-3"
				>
					<div className={header}>
						<h2 className="text-sm font-semibold">{t("recent")}</h2>
						<Button
							size="sm"
							variant="ghost"
							className={action}
							onClick={() => navigate("stories")}
						>
							{t("roadmap")}
							<ArrowRightIcon className="size-3.5" aria-hidden />
						</Button>
					</div>
					{work.isError ? (
						<p className={empty}>
							{t("unavailable")}{" "}
							<button
								type="button"
								className="underline"
								onClick={() => void work.refetch()}
							>
								{t("retry")}
							</button>
						</p>
					) : work.isPending ? (
						<p className={empty}>{t("loading")}</p>
					) : !work.data.length ? (
						<p className={empty}>{t("noWork")}</p>
					) : (
						<ul className="divide-y divide-border">
							{work.data.map((story) => {
								const run = deliveredPullRequest(
									story.codingRuns[0],
								);
								return (
									<li
										key={story.id}
										className="flex items-center justify-between gap-3 py-3"
									>
										<Link
											prefetch={false}
											href={buildStoryDetailsRoute(
												basePath,
												projectId,
												story.id,
											)}
											className="min-w-0 rounded-sm text-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring"
										>
											<span className="line-clamp-2 break-words">
												{story.title}
											</span>
											<span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs font-normal text-muted-foreground">
												<span>#{story.identifier}</span>
												<span>
													{story.status?.name}
												</span>
												<time
													dateTime={new Date(
														story.updatedAt,
													).toISOString()}
												>
													{format.dateTime(
														new Date(
															story.updatedAt,
														),
														{
															month: "short",
															day: "numeric",
														},
													)}
												</time>
											</span>
										</Link>
										{run && (
											<Link
												prefetch={false}
												className="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1.5 text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
												aria-label={t("review", {
													number: run.number,
												})}
												href={{
													pathname: `${basePath}/projects/${projectId}`,
													query: {
														tab: "stories",
														loopStory: story.id,
														loopRun: run.id,
													},
												}}
											>
												<GitPullRequestIcon
													className="size-3.5"
													aria-hidden
												/>
												<span className="hidden sm:inline">
													{t("review", {
														number: run.number,
													})}
												</span>
												<span className="sm:hidden">
													PR #{run.number}
												</span>
											</Link>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</section>
			)}
			{showDecisions && (
				<section
					aria-label={t("decisions")}
					className="min-w-0 @3xl/brief:col-span-2"
				>
					<div className={header}>
						<h2 className="text-sm font-semibold">
							{t("decisions")}
						</h2>
						<Button
							size="sm"
							className={action}
							variant="ghost"
							onClick={() => navigate("decisions")}
						>
							{t("open")}
							<ArrowRightIcon className="size-3.5" aria-hidden />
						</Button>
					</div>
					{decisions.isError ? (
						<p className={empty}>
							{t("unavailable")}{" "}
							<button
								type="button"
								className="underline"
								onClick={() => void decisions.refetch()}
							>
								{t("retry")}
							</button>
						</p>
					) : decisions.isPending ? (
						<p className={empty}>{t("loading")}</p>
					) : !decisions.data.items.length ? (
						<p className={empty}>{t("noDecisions")}</p>
					) : (
						<ul className="divide-y divide-border">
							{decisions.data.items.map((item) => (
								<li key={item.id} className="py-3">
									<p className="line-clamp-2 break-words text-sm font-medium">
										{item.title}
									</p>
									<p className="mt-1 text-xs text-muted-foreground">
										{STATUS_CONFIG[item.status].label}
									</p>
								</li>
							))}
						</ul>
					)}
				</section>
			)}
		</div>
	);
}

function selectRecentWork<T extends { updatedAt: Date }>(data: {
	stories: T[];
}) {
	return data.stories
		.toSorted(
			(a, b) =>
				new Date(b.updatedAt).getTime() -
				new Date(a.updatedAt).getTime(),
		)
		.slice(0, 4);
}
