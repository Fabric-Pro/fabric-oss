"use client";

import { useAgentLabel } from "@saas/agents/hooks/useAgentLabel";
import { inboxItemHref } from "@saas/agents/lib/inbox-item-href";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Card } from "@ui/components/card";
import { Skeleton } from "@ui/components/skeleton";
import {
	ActivityIcon,
	AlertTriangleIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	ChevronRightIcon,
	FileTextIcon,
	FolderIcon,
	LayersIcon,
	ShieldCheckIcon,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

function SectionHeading({
	title,
	count,
	href,
	action,
}: {
	title: string;
	count?: number;
	href: string;
	action: string;
}) {
	return (
		<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
			<h2 className="flex items-baseline gap-2 text-base font-semibold">
				{title}
				{count !== undefined && (
					<span className="text-xs font-normal tabular-nums text-muted-foreground">
						{count}
					</span>
				)}
			</h2>
			<Link
				prefetch={false}
				href={href}
				className="flex min-h-8 items-center gap-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
			>
				{action}
				<ChevronRightIcon aria-hidden className="size-3.5" />
			</Link>
		</div>
	);
}

function Retry({ message, retry }: { message: string; retry: () => void }) {
	const t = useTranslations("workspaceHome");
	return (
		<Card
			role="alert"
			className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm"
		>
			{message}
			<Button size="sm" variant="outline" onClick={retry}>
				{t("retry")}
			</Button>
		</Card>
	);
}

export function WorkspaceHome({
	organizationId,
	basePath,
}: {
	organizationId: string;
	basePath: string;
}) {
	const t = useTranslations("workspaceHome");
	const formatAgentLabel = useAgentLabel();
	const projects = useQuery({
		...orpc.projects.list.queryOptions({
			input: { organizationId, limit: 3, offset: 0, includeDraft: true },
		}),
		retry: false,
	});
	const inbox = useQuery({
		...orpc.agents.inbox.list.queryOptions({
			input: { organizationId, status: "attention", limit: 3 },
		}),
		retry: false,
	});
	const inboxPath = `${basePath}/agents/inbox`;
	return (
		<>
			<section>
				<SectionHeading
					title={t("projects")}
					count={projects.data?.total}
					href={`${basePath}/projects`}
					action={t("all")}
				/>
				{projects.isError || projects.isPaused ? (
					<Retry
						message={t("projectError")}
						retry={() => void projects.refetch()}
					/>
				) : !projects.data ? (
					<Skeleton aria-busy="true" className="h-44" />
				) : !projects.data.projects.length ? (
					<Card className="p-5 text-sm text-muted-foreground">
						{t("empty")}
					</Card>
				) : (
					<ul className="grid gap-3 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-3 xl:gap-4">
						{projects.data.projects.map((project) => (
							<RecentProject
								key={project.id}
								basePath={basePath}
								project={project}
							/>
						))}
					</ul>
				)}
			</section>
			<section>
				<SectionHeading
					title={t("attention")}
					href={inboxPath}
					action={t("inbox")}
				/>
				{inbox.isError || inbox.isPaused ? (
					<Retry
						message={t("inboxError")}
						retry={() => void inbox.refetch()}
					/>
				) : !inbox.data ? (
					<Skeleton aria-busy="true" className="h-24" />
				) : (
					<Card className="shadow-sm">
						{!inbox.data.items.length ? (
							<p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
								<CheckCircle2Icon
									aria-hidden
									className="size-4"
								/>
								{t("clear")}
							</p>
						) : (
							<ul className="divide-y">
								{inbox.data.items.map((item) => {
									const id = item.metadata?.agentId;
									const title =
										item.type === "agent_task" &&
										typeof id === "string"
											? formatAgentLabel(id)
											: item.title;
									const failed = item.status === "failed";
									const Icon = failed
										? AlertTriangleIcon
										: ShieldCheckIcon;
									const href = inboxItemHref(basePath, item);
									const content = (
										<>
											<Icon
												aria-hidden
												className={
													failed
														? "size-4 shrink-0 text-destructive"
														: "size-4 shrink-0 text-muted-foreground"
												}
											/>
											<div className="min-w-0 flex-1">
												<p className="line-clamp-3 text-sm font-medium sm:line-clamp-2 [overflow-wrap:anywhere]">
													{title}
												</p>
												<p className="truncate text-xs text-muted-foreground">
													{[
														item.project?.name,
														item.description,
													]
														.filter(Boolean)
														.join(" · ")}
												</p>
											</div>
											<span className="sr-only shrink-0 text-xs text-muted-foreground sm:not-sr-only">
												{failed
													? t("failed")
													: t("review")}
											</span>
											{href && (
												<ChevronRightIcon
													aria-hidden
													className="size-3.5 shrink-0 text-muted-foreground"
												/>
											)}
										</>
									);
									const rowClass =
										"flex items-center gap-3 rounded-lg px-4 py-3.5";
									return (
										<li key={item.id}>
											{href ? (
												<Link
													prefetch={false}
													href={href}
													className={`${rowClass} hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring`}
												>
													{content}
												</Link>
											) : (
												<div className={rowClass}>
													{content}
												</div>
											)}
										</li>
									);
								})}
							</ul>
						)}
					</Card>
				)}
			</section>
			<Link
				href={`${basePath}?view=activity`}
				prefetch={false}
				className="flex w-fit items-center gap-2 rounded-md py-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
			>
				<ActivityIcon className="size-4" aria-hidden />
				{t("activity")}
				<ArrowRightIcon className="size-3.5" aria-hidden />
			</Link>
		</>
	);
}

function RecentProject({
	basePath,
	project,
}: {
	basePath: string;
	project: {
		id: string;
		name: string;
		status: string;
		description: string | null;
		_count: { contexts: number; documents: number };
	};
}) {
	const t = useTranslations("workspaceHome");
	const href = `${basePath}/projects/${encodeURIComponent(project.id)}`;
	return (
		<li className="min-w-0">
			<Card className="flex h-full flex-col shadow-sm">
				<Link
					href={href}
					prefetch={false}
					className="group flex flex-1 flex-col gap-3 rounded-t-lg p-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
				>
					<div className="flex items-center gap-2.5">
						<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary-active">
							<FolderIcon aria-hidden className="size-4" />
						</span>
						<h3 className="line-clamp-2 text-sm font-semibold [overflow-wrap:anywhere]">
							{project.name}
						</h3>
						{project.status === "DRAFT" && (
							<span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
								{t("draft")}
							</span>
						)}
						<ChevronRightIcon
							aria-hidden
							className="ml-auto size-3.5 shrink-0 text-muted-foreground"
						/>
					</div>
					{project.description && (
						<p className="line-clamp-2 text-[0.8125rem] leading-5 text-muted-foreground [overflow-wrap:anywhere]">
							{project.description}
						</p>
					)}
				</Link>
				<div className="flex flex-wrap items-center justify-between gap-1 border-t px-2 py-1">
					<Link
						href={`${href}?tab=context`}
						prefetch={false}
						className="flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
					>
						<LayersIcon
							aria-hidden
							className="size-3.5 text-muted-foreground"
						/>
						{t("sources", {
							count: project._count.contexts,
						})}
						<span className="sr-only">
							{" "}
							{t("forProject", { name: project.name })}
						</span>
					</Link>
					<Link
						href={`${href}?tab=documents`}
						prefetch={false}
						className="flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
					>
						<FileTextIcon
							aria-hidden
							className="size-3.5 text-muted-foreground"
						/>
						{t("documents", {
							count: project._count.documents,
						})}
						<span className="sr-only">
							{" "}
							{t("forProject", { name: project.name })}
						</span>
					</Link>
				</div>
			</Card>
		</li>
	);
}
