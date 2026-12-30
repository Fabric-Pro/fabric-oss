"use client";

import { isWorkflowLive } from "@repo/utils/workflow-status";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { cn } from "@ui/lib";
import { formatDistanceToNow } from "date-fns";
import {
	ArrowRightIcon,
	CopyIcon,
	MoreHorizontalIcon,
	PauseIcon,
	PlayIcon,
	TrashIcon,
	ZapIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { WORKFLOW_STATUS_DISPLAY } from "../lib/workflow-status-display";
import { ScheduledBadge } from "./ScheduledBadge";

interface WorkflowCardProps {
	workflow: {
		id: string;
		name: string;
		description: string | null;
		status: "DRAFT" | "PUBLISHED" | "ACTIVE" | "PAUSED" | "ARCHIVED";
		triggerType: string;
		version: number;
		heroEmojis?: string[];
		heroImageUrl?: string | null;
		updatedAt: Date;
		lastRunAt?: Date | null;
		_count: {
			executions: number;
			versions: number;
		};
	};
	variant?: "grid" | "list" | "navigator" | "directory";
	selected?: boolean;
	onBeforeAction?: () => boolean;
	onRefresh?: () => void;
}

function StatusBadge({
	status,
}: {
	status: WorkflowCardProps["workflow"]["status"];
}) {
	const statusInfo =
		WORKFLOW_STATUS_DISPLAY[status] ?? WORKFLOW_STATUS_DISPLAY.DRAFT;
	return (
		<span
			className={cn(
				"text-[10px] px-1.5 py-0.5 rounded font-medium leading-tight flex items-center gap-1",
				statusInfo.className,
			)}
		>
			<span className={cn("h-1.5 w-1.5 rounded-full", statusInfo.dot)} />
			{statusInfo.label}
		</span>
	);
}

export function WorkflowCard({
	workflow,
	variant = "grid",
	onRefresh,
	selected,
	onBeforeAction,
}: WorkflowCardProps) {
	const router = useRouter();
	const { basePath: orgBasePath, organizationId } = useOrganizationContext();
	const basePath = `${orgBasePath}/workflows`;

	const deleteMutation = useMutation(
		orpc.workflows.delete.mutationOptions({
			onSuccess: () => {
				toast.success("Workflow deleted");
				onRefresh?.();
				if (selected) {
					router.push(basePath);
				}
			},
			onError: () => {
				toast.error("Failed to delete workflow");
			},
		}),
	);

	const duplicateMutation = useMutation(
		orpc.workflows.duplicate.mutationOptions({
			onSuccess: (data) => {
				toast.success("Workflow duplicated");
				router.push(`${basePath}/${data.workflow.id}`);
			},
			onError: () => {
				toast.error("Failed to duplicate workflow");
			},
		}),
	);

	const updateMutation = useMutation(
		orpc.workflows.update.mutationOptions({
			onSuccess: () => {
				toast.success("Workflow updated");
				onRefresh?.();
			},
			onError: () => {
				toast.error("Failed to update workflow");
			},
		}),
	);

	// PUBLISHED and ACTIVE are the same thing to every trigger path, so a
	// published workflow is already live. Keying the toggle on ACTIVE alone
	// offered "Activate" on a workflow that was already accepting webhooks and
	// firing its schedule, and left Pause two clicks away behind that no-op.
	const isLive = isWorkflowLive(workflow.status);

	const handleStatusToggle = () => {
		const newStatus = isLive ? "PAUSED" : "ACTIVE";
		updateMutation.mutate({
			id: workflow.id,
			organizationId,
			status: newStatus,
		});
	};

	const isScheduled = workflow.triggerType === "SCHEDULE";

	if (variant === "navigator" || variant === "directory") {
		const directory = variant === "directory";
		return (
			<div
				className={cn(
					"flex items-center focus-within:ring-1 focus-within:ring-ring",
					directory
						? "py-1"
						: "mb-1 rounded-md border border-transparent",
					selected ? "border-border bg-accent" : "hover:bg-accent/60",
				)}
			>
				<Link
					prefetch={false}
					href={`${basePath}/${workflow.id}`}
					aria-current={selected ? "page" : undefined}
					onClick={(e) => {
						if (!selected && onBeforeAction && !onBeforeAction()) {
							e.preventDefault();
						}
					}}
					className={cn(
						"min-w-0 flex-1 rounded-md px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-ring",
						directory && "flex items-center gap-3",
					)}
				>
					{directory && (
						<ZapIcon className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
					)}
					<div className="min-w-0 flex-1">
						<span
							className="block truncate text-sm font-medium"
							title={workflow.name}
						>
							{workflow.name}
						</span>
						{directory && workflow.description && (
							<p className="truncate text-[13px] text-muted-foreground">
								{workflow.description}
							</p>
						)}
					</div>
					{directory && (
						<span className="hidden text-xs text-muted-foreground sm:block">
							{workflow._count.executions} runs
						</span>
					)}
					<span
						className={cn(
							"block text-xs text-muted-foreground",
							directory ? "text-right" : "mt-1",
						)}
					>
						{isLive
							? "Published"
							: WORKFLOW_STATUS_DISPLAY[workflow.status].label}
						{isScheduled ? " · Scheduled" : ""}
					</span>
				</Link>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							size="icon-sm"
							variant="ghost"
							className="mr-1 shrink-0"
							aria-label={`Actions for ${workflow.name}`}
						>
							<MoreHorizontalIcon
								strokeWidth={2.5}
								className="size-4"
							/>
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						{workflow.status !== "DRAFT" && (
							<DropdownMenuItem
								onSelect={() => {
									if (!onBeforeAction || onBeforeAction()) {
										handleStatusToggle();
									}
								}}
							>
								{isLive ? "Pause workflow" : "Resume workflow"}
							</DropdownMenuItem>
						)}
						<DropdownMenuItem
							onSelect={() => {
								if (!onBeforeAction || onBeforeAction()) {
									duplicateMutation.mutate({
										id: workflow.id,
										organizationId,
									});
								}
							}}
						>
							Duplicate workflow
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							className="text-destructive"
							onSelect={() => {
								if (
									(!onBeforeAction || onBeforeAction()) &&
									window.confirm(
										`Delete workflow “${workflow.name}”? This cannot be undone.`,
									)
								) {
									deleteMutation.mutate({
										id: workflow.id,
										organizationId,
									});
								}
							}}
						>
							Delete workflow
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		);
	}

	const triggerLabel = workflow.triggerType
		.toLowerCase()
		.replace(/_/g, " ")
		.replace(/\b\w/g, (l) => l.toUpperCase());

	// List view variant
	if (variant === "list") {
		return (
			<div className="w-full text-left hover:bg-muted/50 transition-colors border rounded-lg p-4">
				<div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
					<Link
						href={`${basePath}/${workflow.id}`}
						className="flex-1 min-w-0 rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
					>
						<h3 className="font-medium mb-1">{workflow.name}</h3>
						<p className="text-sm text-muted-foreground line-clamp-1">
							{workflow.description || "No description"}
						</p>
					</Link>
					<div className="flex flex-wrap items-center gap-3 sm:shrink-0 sm:flex-nowrap sm:gap-4">
						{isScheduled && <ScheduledBadge />}
						<StatusBadge status={workflow.status} />
						<span className="text-sm text-muted-foreground">
							{workflow._count.executions} runs
						</span>
						<DropdownMenu>
							<DropdownMenuTrigger
								asChild
								onClick={(e) => e.stopPropagation()}
							>
								<Button
									variant="ghost"
									size="icon"
									aria-label="Workflow actions"
								>
									<MoreHorizontalIcon
										strokeWidth={2.5}
										className="h-4 w-4"
									/>
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuItem
									onClick={(e) => {
										e.stopPropagation();
										handleStatusToggle();
									}}
								>
									{isLive ? (
										<>
											<PauseIcon className="h-4 w-4 mr-2" />
											Pause
										</>
									) : (
										<>
											<PlayIcon className="h-4 w-4 mr-2" />
											Activate
										</>
									)}
								</DropdownMenuItem>
								<DropdownMenuItem
									onClick={(e) => {
										e.stopPropagation();
										duplicateMutation.mutate({
											id: workflow.id,
											organizationId,
										});
									}}
								>
									<CopyIcon className="h-4 w-4 mr-2" />
									Duplicate
								</DropdownMenuItem>
								<DropdownMenuSeparator />
								<DropdownMenuItem
									className="text-destructive"
									onClick={(e) => {
										e.stopPropagation();
										deleteMutation.mutate({
											id: workflow.id,
											organizationId,
										});
									}}
								>
									<TrashIcon className="h-4 w-4 mr-2" />
									Delete
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</div>
			</div>
		);
	}

	// Grid view — compact tile
	return (
		<div className="group relative flex flex-col rounded-lg border bg-card transition-colors hover:border-primary/30 hover:bg-muted/20">
			{/* Header */}
			<div
				data-testid="workflow-card-header"
				className="flex gap-3 p-4 pb-3"
			>
				{/* Icon */}
				<button
					type="button"
					aria-label={`Open ${workflow.name}`}
					className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-secondary/10 cursor-pointer"
					onClick={() => router.push(`${basePath}/${workflow.id}`)}
				>
					<ZapIcon className="h-4.5 w-4.5 text-muted-foreground" />
				</button>

				<div className="flex-1 min-w-0">
					<button
						type="button"
						className="w-full text-left cursor-pointer"
						onClick={() =>
							router.push(`${basePath}/${workflow.id}`)
						}
					>
						<h3 className="font-semibold text-sm leading-snug line-clamp-2 group-hover:text-primary transition-colors">
							{workflow.name}
						</h3>
					</button>
					<p className="mt-1 text-xs text-muted-foreground line-clamp-2 leading-relaxed">
						{workflow.description || "No description provided"}
					</p>
				</div>

				{/* Only the menu shares the title row; the status lives in the meta row below, so the title keeps the card's width */}
				<div className="shrink-0">
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Workflow actions"
								className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity"
								onClick={(e) => e.stopPropagation()}
							>
								<MoreHorizontalIcon
									strokeWidth={2.5}
									className="h-3.5 w-3.5"
								/>
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem
								onClick={(e) => {
									e.stopPropagation();
									handleStatusToggle();
								}}
							>
								{isLive ? (
									<>
										<PauseIcon className="h-4 w-4 mr-2" />
										Pause
									</>
								) : (
									<>
										<PlayIcon className="h-4 w-4 mr-2" />
										Activate
									</>
								)}
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={(e) => {
									e.stopPropagation();
									duplicateMutation.mutate({
										id: workflow.id,
										organizationId,
									});
								}}
							>
								<CopyIcon className="h-4 w-4 mr-2" />
								Duplicate
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								className="text-destructive"
								onClick={(e) => {
									e.stopPropagation();
									deleteMutation.mutate({
										id: workflow.id,
										organizationId,
									});
								}}
							>
								<TrashIcon className="h-4 w-4 mr-2" />
								Delete
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>

			{/* Status, trigger + version badges */}
			<div
				data-testid="workflow-card-meta"
				className="px-4 pb-3 flex flex-wrap items-center gap-1.5"
			>
				<StatusBadge status={workflow.status} />
				{isScheduled ? (
					<ScheduledBadge />
				) : (
					<span className="text-[10px] px-1.5 py-0.5 rounded-sm font-medium bg-muted text-muted-foreground">
						{triggerLabel}
					</span>
				)}
				<span className="text-[10px] px-1.5 py-0.5 rounded-sm font-medium bg-muted text-muted-foreground">
					v{workflow.version}
				</span>
			</div>

			{/* Footer */}
			<div className="mt-auto flex items-center justify-between border-t px-4 py-2.5">
				<div className="flex items-center gap-3 text-[11px] text-muted-foreground">
					<span>{workflow._count.executions} runs</span>
					<span>
						{workflow.lastRunAt
							? `Last run ${formatDistanceToNow(workflow.lastRunAt, { addSuffix: true })}`
							: `Edited ${formatDistanceToNow(workflow.updatedAt, { addSuffix: true })}`}
					</span>
				</div>
				<ArrowRightIcon className="h-3.5 w-3.5 text-primary opacity-0 group-hover:opacity-100 group-hover:translate-x-0.5 transition-[opacity,transform] duration-150" />
			</div>
		</div>
	);
}
