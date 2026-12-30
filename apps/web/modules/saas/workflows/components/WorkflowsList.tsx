"use client";
import {
	hasPermission,
	Permissions,
	resolveOrgPermissions,
} from "@repo/permissions";

import { isWorkflowLive } from "@repo/utils/workflow-status";
import { PageTourButton } from "@saas/get-started/components/PageTourButton";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import {
	DirectoryError,
	DirectoryPages,
	DirectorySearch,
	useDirectorySearch,
} from "@saas/shared/components/DirectoryControls";
import { WorkflowsIcon } from "@saas/shared/components/icons/WorkflowsIcon";
import { useSidebarCollapse } from "@saas/shared/contexts/SidebarCollapseContext";
import { Spinner } from "@shared/components/Spinner";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { cn } from "@ui/lib";
import {
	ClockIcon,
	PanelLeftCloseIcon,
	PanelLeftOpenIcon,
	PlusIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { WorkflowCard } from "./WorkflowCard";

const WorkflowEditor = dynamic(
	() => import("./WorkflowEditor").then((m) => m.WorkflowEditor),
	{
		ssr: false,
		loading: () => (
			<output className="m-auto text-sm text-muted-foreground">
				Opening workflow…
			</output>
		),
	},
);

/** One navigator and one persisted editor for both workflow entry routes. */
export function WorkflowsList({ workflowId }: { workflowId?: string }) {
	const router = useRouter();
	const client = useQueryClient();
	const t = useTranslations("workflows.studio");
	const { organizationId, basePath, userRole } = useOrganizationContext();
	const canCreate =
		!!userRole &&
		hasPermission(
			resolveOrgPermissions(userRole),
			Permissions.WORKSPACE_CREATE,
		);
	const { setTransientCollapsed } = useSidebarCollapse();
	const {
		value,
		setValue,
		term: search,
		offset,
		setOffset,
	} = useDirectorySearch();
	const [status, setStatus] = useState("all");
	const [scheduled, setScheduled] = useState(false);
	const [navigatorOpen, setNavigatorOpen] = useState(true);
	const [dirty, setDirty] = useState(false);

	useEffect(() => {
		setDirty(false);
	}, [workflowId, organizationId]);
	useEffect(() => {
		if (!workflowId || !window.matchMedia) {
			return;
		}
		const media = window.matchMedia("(max-width: 1279px)");
		const collapse = () => {
			if (media.matches) {
				setNavigatorOpen(false);
			}
		};
		collapse();
		media.addEventListener?.("change", collapse);
		return () => media.removeEventListener?.("change", collapse);
	}, [workflowId]);

	const path = `${basePath}/workflows`;
	useEffect(() => {
		// Keep navigation and the shell offset in the same state. Fullscreen
		// navigation expands as an overlay and would cover this navigator.
		if (!workflowId) {
			return;
		}
		setTransientCollapsed(true);
		return () => setTransientCollapsed(null);
	}, [setTransientCollapsed, workflowId]);
	const { data, isLoading, error, refetch } = useQuery(
		orpc.workflows.list.queryOptions({
			enabled: Boolean(organizationId),
			input: {
				organizationId,
				limit: 50,
				summary: true,
				offset,
				search: search || undefined,
				triggerType: scheduled ? "SCHEDULE" : undefined,
				statuses:
					status === "ACTIVE" ? ["ACTIVE", "PUBLISHED"] : undefined,
				status:
					status === "all" || status === "ACTIVE"
						? undefined
						: (status as "DRAFT" | "PAUSED" | "ARCHIVED"),
			},
		}),
	);
	const all = data?.workflows ?? [];
	const matchesStatus = (value: string, filter: string) =>
		filter === "all" ||
		(filter === "ACTIVE" ? isWorkflowLive(value) : value === filter);
	const workflows = all.filter(
		(w) =>
			matchesStatus(w.status, status) &&
			(!scheduled || w.triggerType === "SCHEDULE") &&
			(w.name.toLowerCase().includes(search.toLowerCase()) ||
				w.description?.toLowerCase().includes(search.toLowerCase())),
	);
	const canLeave = () =>
		!dirty || window.confirm("Discard unsaved workflow changes?");
	const create = useMutation(
		orpc.workflows.create.mutationOptions({
			onSuccess: (result) => {
				setDirty(false);
				void client.invalidateQueries({
					queryKey: orpc.workflows.list.key(),
					refetchType: "none",
				});
				router.push(`${path}/${result.workflow.id}`);
			},
			onError: () => toast.error("Failed to create workflow"),
		}),
	);
	const createWorkflow = () => {
		if (canLeave()) {
			create.mutate({
				name: "Untitled Workflow",
				triggerType: "MANUAL",
				organizationId,
			});
		}
	};
	const createButton = canCreate && (
		<Button
			className={
				workflowId
					? "w-full"
					: "shrink-0 rounded-lg bg-foreground text-background hover:bg-foreground/90"
			}
			size="sm"
			data-onboarding-target="workflows-new"
			disabled={create.isPending || !organizationId}
			onClick={createWorkflow}
		>
			<PlusIcon className="size-4" />
			{create.isPending ? "Creating…" : "New workflow"}
		</Button>
	);
	const filters = (
		<div
			className={
				workflowId ? "space-y-2" : "flex flex-col gap-2 sm:flex-row"
			}
		>
			<DirectorySearch
				label="Search workflows"
				data-onboarding-target="workflows-search"
				value={value}
				onChange={setValue}
			/>
			<div
				className="flex items-center gap-2"
				data-onboarding-target="workflows-status-filter"
			>
				<Select
					value={status}
					onValueChange={(value) => {
						setStatus(value);
						setOffset(0);
					}}
				>
					<SelectTrigger
						aria-label={t("statusLabel")}
						className={
							workflowId
								? "h-8 min-w-0 flex-1 px-2 text-xs"
								: "h-9 min-w-0 flex-1 rounded-lg text-[13px]"
						}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{[
							["all", t("allStatuses")],
							["ACTIVE", t("filterActive")],
							["DRAFT", t("filterDraft")],
							["PAUSED", t("filterPaused")],
							["ARCHIVED", t("filterArchived")],
						].map(([value, label]) => (
							<SelectItem key={value} value={value}>
								{label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Button
					type="button"
					variant={scheduled ? "secondary" : "outline"}
					size="sm"
					aria-pressed={scheduled}
					onClick={() => {
						setScheduled(!scheduled);
						setOffset(0);
					}}
					className={
						workflowId
							? "h-8 shrink-0 gap-1.5 px-2 text-xs"
							: "h-9 shrink-0 gap-1.5 rounded-lg text-[13px]"
					}
				>
					<ClockIcon className="size-3.5" />
					{t("filterScheduled")}
				</Button>
			</div>
		</div>
	);
	const filtered = Boolean(search || status !== "all" || scheduled);
	const results = (
		<>
			<nav
				aria-label="Saved workflows"
				className={
					workflowId
						? "min-h-0 flex-1 overflow-y-auto p-2"
						: "divide-y border-t"
				}
			>
				{isLoading ? (
					<Spinner className="mx-auto my-6" />
				) : error ? (
					<DirectoryError
						name="workflows"
						retry={() => void refetch()}
					/>
				) : !workflows.length ? (
					<div
						className={cn(
							"text-center text-sm text-muted-foreground",
							workflowId
								? "px-2 py-5"
								: "mx-auto max-w-sm space-y-3 py-16",
						)}
					>
						{!workflowId && (
							<WorkflowsIcon className="mx-auto size-6" />
						)}
						<p className="font-medium text-foreground">
							{filtered
								? "No workflows found matching your filters"
								: "Your saved workflows will appear here."}
						</p>
						{filtered ? (
							<Button
								size="sm"
								variant="ghost"
								onClick={() => {
									setValue("");
									setScheduled(false);
									setStatus("all");
									setOffset(0);
								}}
							>
								Clear filters
							</Button>
						) : (
							canCreate &&
							!workflowId && (
								<p className="leading-6">
									Start a draft, connect your tools and test
									each step before publishing.
								</p>
							)
						)}
					</div>
				) : (
					workflows.map((w) => (
						<WorkflowCard
							key={w.id}
							workflow={w}
							variant={workflowId ? "navigator" : "directory"}
							selected={workflowId === w.id}
							onBeforeAction={canLeave}
							onRefresh={() => void refetch()}
						/>
					))
				)}
			</nav>
			<DirectoryPages
				label="Workflow pages"
				offset={offset}
				limit={50}
				loading={isLoading}
				hasMore={data?.hasMore}
				setOffset={setOffset}
			/>
		</>
	);
	const connections = (
		<Link
			href={`${basePath}/connections`}
			onClick={(e) => {
				if (!canLeave()) {
					e.preventDefault();
				}
			}}
			className={cn(
				"text-[13px] text-muted-foreground hover:text-foreground",
				workflowId && "border-t p-3",
			)}
		>
			Manage connections ↗
		</Link>
	);
	if (!workflowId) {
		return (
			<section
				aria-label="Workflow studio"
				className="mx-auto h-full min-h-0 w-full min-w-0 max-w-[1072px] space-y-5 overflow-y-auto px-6 py-5 sm:py-8"
			>
				<div className="flex items-center justify-between gap-2">
					<h1 className="flex items-center gap-1 text-xl font-semibold tracking-tight">
						Workflows <PageTourButton pageId="workflows" />
					</h1>
					{createButton}
				</div>
				{filters}
				{results}
				<div className="flex justify-end">{connections}</div>
			</section>
		);
	}
	return (
		<section
			aria-label="Workflow studio"
			className="flex flex-1 min-h-0 h-full w-full overflow-hidden border-y bg-background"
		>
			<div
				className={cn(
					"flex shrink-0 flex-col border-r bg-muted/20",
					navigatorOpen ? "w-full md:w-64" : "w-11",
				)}
			>
				<div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b px-2">
					{navigatorOpen && (
						<h1 className="flex items-center gap-2 px-1 text-sm font-semibold">
							<WorkflowsIcon className="size-4" />
							Workflows <PageTourButton pageId="workflows" />
						</h1>
					)}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={
							navigatorOpen
								? "Hide workflow navigator"
								: "Show workflow navigator"
						}
						onClick={() => setNavigatorOpen(!navigatorOpen)}
					>
						{navigatorOpen ? (
							<PanelLeftCloseIcon className="size-4" />
						) : (
							<PanelLeftOpenIcon className="size-4" />
						)}
					</Button>
				</div>
				{navigatorOpen && (
					<>
						<div className="space-y-3 border-b p-3">
							{createButton}
							{filters}
						</div>
						{results}
						{connections}
					</>
				)}
			</div>
			<div
				className={cn(
					"min-w-0 flex-1 flex-col",
					navigatorOpen ? "hidden md:flex" : "flex",
				)}
			>
				<WorkflowEditor
					key={`${organizationId}:${workflowId}`}
					workflowId={workflowId}
					onDirtyChange={setDirty}
				/>
			</div>
		</section>
	);
}
