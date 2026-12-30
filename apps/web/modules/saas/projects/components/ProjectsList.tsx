"use client";

import {
	hasPermission,
	Permissions,
	resolveOrgPermissions,
} from "@repo/permissions";
import { useSession } from "@saas/auth/hooks/use-session";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { CollectionViewSwitch } from "@saas/shared/components/CollectionViewSwitch";
import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import { DirectorySearch } from "@saas/shared/components/DirectoryControls";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { Pagination } from "@saas/shared/components/Pagination";
import { Spinner } from "@shared/components/Spinner";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Label } from "@ui/components/label";
import { Switch } from "@ui/components/switch";
import { TooltipProvider } from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import {
	ChevronDownIcon,
	FolderOpenIcon,
	ListChecksIcon,
	ListFilterIcon,
	PlusIcon,
	SearchIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
	parseAsInteger,
	parseAsString,
	parseAsStringLiteral,
	useQueryStates,
} from "nuqs";
import { type ComponentProps, useState } from "react";
import { toast } from "sonner";
import { useDebounceValue } from "usehooks-ts";
import { shouldShowSharedProjects } from "../lib/shared-projects-visibility";
import { DraftProjectBanner } from "./DraftProjectBanner";
import { ProjectCard } from "./ProjectCard";
import { ProjectsHero } from "./ProjectsHero";

const statuses = [
	"all",
	"DRAFT",
	"ACTIVE",
	"COMPLETED",
	"ARCHIVED",
	"deleted",
] as const;
const params = {
	status: parseAsStringLiteral(statuses).withDefault("all"),
	view: parseAsStringLiteral(["grid", "list"] as const).withDefault("list"),
	q: parseAsString.withDefault(""),
	page: parseAsInteger.withDefault(1),
};
const pageSize = 50;
type ListedProject = ComponentProps<typeof ProjectCard>["project"];

const SHOW_ALL_PROJECTS_STORAGE_KEY = "fabric-projects-show-all";

export function ProjectsList() {
	const t = useTranslations("projects.directory");
	const { user } = useSession();
	const { organizationId, basePath, userRole, isGuest } =
		useOrganizationContext();
	const queryClient = useQueryClient();
	const { confirm } = useConfirmationAlert();
	const [
		{ q: searchQuery, status: statusFilter, view: viewMode, page },
		setParams,
	] = useQueryStates(params);
	const [debouncedSearch] = useDebounceValue(searchQuery.trim(), 220);
	const searching = searchQuery.trim() !== debouncedSearch;
	const currentPage = Math.min(1_000_000, Math.max(1, page));
	const offset = (currentPage - 1) * pageSize;
	const canCreate =
		!!organizationId &&
		!isGuest &&
		!!userRole &&
		hasPermission(
			resolveOrgPermissions(userRole),
			Permissions.PROJECT_CREATE,
		);
	const [isSelectionMode, setIsSelectionMode] = useState(false);
	const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
	const projectsBasePath = `${basePath}/projects`;
	const isShowingDeleted = statusFilter === "deleted";

	// Admins inherit Project Editor on the reports of every live project, so they
	// may list projects they hold no row on. Off until they ask, so the list
	// stays their own. The server decides again.
	const reportSuite = useFeatureFlag("REPORT_SUITE_V2");
	const { data: reportCapabilities } = useQuery({
		...orpc.reports.capabilities.queryOptions({ input: {} }),
		enabled: reportSuite && organizationId !== null,
		retry: false,
	});
	const canListAllProjects =
		reportCapabilities?.isOrganizationAdmin === true ||
		reportCapabilities?.isPlatformAdmin === true;
	// Kept for this browser tab, so Back from a project finds the same list.
	const showAllProjectsKey = `${SHOW_ALL_PROJECTS_STORAGE_KEY}-${organizationId}`;
	const [showAllProjects, setShowAllProjects] = useState(
		() =>
			typeof window !== "undefined" &&
			sessionStorage.getItem(showAllProjectsKey) === "true",
	);
	const changeShowAllProjects = (show: boolean) => {
		exitSelectionMode();
		void setParams({ page: 1 });
		setShowAllProjects(show);
		sessionStorage.setItem(showAllProjectsKey, String(show));
	};

	const { data, isLoading, isError, refetch } = useQuery({
		...orpc.projects.list.queryOptions({
			input: {
				organizationId,
				limit: pageSize,
				offset,
				search: debouncedSearch || undefined,
				deletedOnly: isShowingDeleted,
				// Return per-status tab counts in this one call instead of
				// firing a separate list query per filter tab.
				includeStatusCounts: true,
				includeDraft:
					statusFilter === "all" || statusFilter === "deleted",
				status:
					statusFilter === "all" || statusFilter === "deleted"
						? undefined
						: (statusFilter as
								| "DRAFT"
								| "ACTIVE"
								| "COMPLETED"
								| "ARCHIVED"),
			},
		}),
		enabled: !!organizationId && !searching,
	});

	const listsAllProjects =
		canListAllProjects &&
		showAllProjects &&
		!isShowingDeleted &&
		statusFilter !== "DRAFT";
	const {
		data: allProjectsData,
		isLoading: isLoadingAllProjects,
		isError: isAllProjectsError,
		refetch: refetchAllProjects,
	} = useQuery({
		...orpc.reports.organizationProjects.queryOptions({
			input: {
				organizationId,
				limit: pageSize,
				offset,
				search: debouncedSearch || undefined,
				status:
					statusFilter === "all" || statusFilter === "deleted"
						? undefined
						: (statusFilter as "ACTIVE" | "COMPLETED" | "ARCHIVED"),
			},
		}),
		enabled: listsAllProjects && !searching,
	});
	const refetchProjects = () => {
		void refetch();
		if (listsAllProjects) {
			void refetchAllProjects();
		}
	};

	const projects: ListedProject[] =
		(listsAllProjects ? allProjectsData?.projects : data?.projects) ?? [];
	const ownerDeletedCount = data?.ownerDeletedCount ?? 0;

	// "Shared with me" — org projects where the user is a project-scoped
	// guest. Personal context only; independent of the status filter pills
	// and search above. Hidden entirely when empty.
	const tShared = useTranslations("projects.sharedWithMe");
	const isPersonalContext = organizationId === null;
	const { data: guestData, refetch: refetchGuestProjects } = useQuery({
		...orpc.projects.listGuest.queryOptions(),
		enabled: isPersonalContext,
	});
	const guestProjects = guestData?.projects ?? [];
	const showSharedProjects = shouldShowSharedProjects({
		organizationId,
		guestProjectCount: guestProjects.length,
	});

	// Per-status tab counts now come from the single list query above
	// (includeStatusCounts), instead of one extra list query per status.
	const statusCounts =
		(listsAllProjects
			? allProjectsData?.statusCounts
			: data?.statusCounts) ?? {};

	const counts = {
		...statusCounts,
		all: Object.values(statusCounts).reduce(
			(sum: number, n) => sum + Number(n),
			0,
		),
		DRAFT: data?.statusCounts?.DRAFT,
		deleted: ownerDeletedCount,
	} as Record<string, number | undefined>;
	const ownerProjectIds = new Set(
		projects
			.filter(
				(project) =>
					project.userId === user?.id ||
					project.members?.some((member) => member.role === "OWNER"),
			)
			.map((project) => project.id),
	);
	const ownerProjects = projects.filter((project) =>
		ownerProjectIds.has(project.id),
	);
	// An admin's list holds projects they reach through their organization role
	// alone: only Reports opens for them there, so nothing else is offered.
	const belongsToProject = (project: ListedProject) =>
		project.userId === user?.id || (project.members?.length ?? 0) > 0;
	const visibleProjects = isShowingDeleted ? ownerProjects : projects;

	const bulkDeleteMutation = useMutation({
		mutationFn: async (ids: string[]) => {
			return await orpcClient.projects.bulkDelete({
				ids,
				organizationId,
			});
		},
		onSuccess: (result) => {
			const msg =
				result.skippedCount > 0
					? `${result.deletedCount} project${result.deletedCount !== 1 ? "s" : ""} moved to trash (${result.skippedCount} skipped — not owner)`
					: `${result.deletedCount} project${result.deletedCount !== 1 ? "s" : ""} moved to trash`;
			toast.success(msg);
			void queryClient.invalidateQueries({
				queryKey: orpc.projects.list.key(),
			});
			setSelectedIds(new Set());
			setIsSelectionMode(false);
			refetchProjects();
		},
		onError: (error) => {
			toast.error("Failed to delete projects", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const handleSelect = (id: string, selected: boolean) => {
		if (selected && !ownerProjectIds.has(id)) {
			return;
		}
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (selected) {
				next.add(id);
			} else {
				next.delete(id);
			}
			return next;
		});
	};

	const handleSelectAll = (checked: boolean) => {
		if (checked) {
			setSelectedIds(new Set(ownerProjects.map((project) => project.id)));
		} else {
			setSelectedIds(new Set());
		}
	};

	const handleBulkDelete = () => {
		const ids = Array.from(selectedIds).filter((id) =>
			ownerProjectIds.has(id),
		);
		const count = ids.length;
		if (!count) {
			return;
		}
		confirm({
			title: "Delete Projects",
			message: `Are you sure you want to delete ${count} project${count !== 1 ? "s" : ""}? They will be moved to trash and automatically deleted after 7 days.`,
			confirmLabel: "Delete",
			cancelLabel: "Cancel",
			destructive: true,
			onConfirm: () => {
				bulkDeleteMutation.mutate(ids);
			},
		});
	};

	const exitSelectionMode = () => {
		setIsSelectionMode(false);
		setSelectedIds(new Set());
	};

	const total = (listsAllProjects ? allProjectsData : data)?.total ?? 0;
	const loading =
		searching ||
		!organizationId ||
		(listsAllProjects ? isLoadingAllProjects : isLoading);
	const failed = listsAllProjects ? isAllProjectsError : isError;
	const filtered =
		!!searchQuery || statusFilter !== "all" || currentPage !== 1;
	const empty = !loading && !failed && !filtered && !visibleProjects.length;
	const showTools =
		filtered || visibleProjects.length > 0 || ownerDeletedCount > 0;
	const selectedCount = ownerProjects.filter((project) =>
		selectedIds.has(project.id),
	).length;
	const createAction = canCreate ? (
		<Button
			asChild
			size="sm"
			data-onboarding-target="projects-new"
			className="rounded-lg bg-foreground text-[13px] text-background hover:bg-foreground/85 active:bg-foreground"
		>
			<Link href={`${projectsBasePath}/new`}>
				<PlusIcon className="size-4" aria-hidden />
				{t("new")}
			</Link>
		</Button>
	) : null;
	const showScope =
		canListAllProjects && !isShowingDeleted && statusFilter !== "DRAFT";

	return (
		<div className="min-w-0 space-y-5">
			<ProjectsHero
				actions={empty && !showTools ? undefined : createAction}
			/>
			<DraftProjectBanner />
			{showTools && (
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<div className="w-full min-w-0 sm:max-w-sm sm:flex-1">
						<DirectorySearch
							label={t("search")}
							data-onboarding-target="projects-search"
							value={searchQuery}
							onChange={(q) => {
								exitSelectionMode();
								void setParams({ q, page: 1 });
							}}
						/>
					</div>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								data-onboarding-target="projects-status-filter"
								variant="ghost"
								size="sm"
								className="gap-1.5 rounded-lg text-[13px] font-normal"
								aria-label={t("filter", {
									status: t(statusFilter),
								})}
							>
								<ListFilterIcon
									className="size-4 text-muted-foreground"
									aria-hidden
								/>
								{t(statusFilter)}
								<ChevronDownIcon
									className="size-3.5 text-muted-foreground"
									aria-hidden
								/>
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" className="w-48">
							<DropdownMenuRadioGroup
								value={statusFilter}
								onValueChange={(value) => {
									const status = statuses.find(
										(item) => item === value,
									);
									if (status) {
										exitSelectionMode();
										void setParams({ status, page: 1 });
									}
								}}
							>
								{statuses.map((status) => {
									if (
										status === "deleted" &&
										!ownerDeletedCount &&
										!isShowingDeleted
									) {
										return null;
									}
									const count = counts[status];
									return (
										<DropdownMenuRadioItem
											key={status}
											value={status}
											className="gap-4"
										>
											{t(status)}
											<span className="ml-auto text-xs tabular-nums text-muted-foreground">
												{count ?? 0}
											</span>
										</DropdownMenuRadioItem>
									);
								})}
							</DropdownMenuRadioGroup>
						</DropdownMenuContent>
					</DropdownMenu>
					<div className="ml-auto flex items-center gap-2">
						{!isShowingDeleted &&
							ownerProjects.length > 0 &&
							!isSelectionMode && (
								<Button
									variant="ghost"
									size="icon-sm"
									onClick={() => setIsSelectionMode(true)}
									aria-label={t("select")}
									title={t("select")}
									className="text-muted-foreground"
								>
									<ListChecksIcon
										aria-hidden
										className="size-4"
									/>
								</Button>
							)}
						<CollectionViewSwitch
							value={viewMode}
							onChange={(view) => void setParams({ view })}
						/>
					</div>
				</div>
			)}
			{showScope && (
				<div className="flex items-center gap-2">
					<Switch
						id="all-organization-projects"
						checked={showAllProjects}
						onCheckedChange={changeShowAllProjects}
					/>
					<Label
						htmlFor="all-organization-projects"
						className="text-muted-foreground text-[13px]"
					>
						{t("organization")}
					</Label>
				</div>
			)}
			{isSelectionMode && (
				<div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted px-4 py-2">
					<Checkbox
						checked={
							selectedCount === ownerProjects.length &&
							selectedCount > 0
						}
						onCheckedChange={handleSelectAll}
						aria-label={t("selectAll")}
					/>
					<span className="flex-1 text-sm">
						{t("selected", { count: selectedCount })}
					</span>
					<Button
						variant="destructive"
						size="sm"
						disabled={
							!selectedCount ||
							bulkDeleteMutation.isPending ||
							loading
						}
						onClick={handleBulkDelete}
					>
						<Trash2Icon className="size-4" aria-hidden />
						{t("trash")}
					</Button>
					<Button
						variant="ghost"
						size="sm"
						onClick={exitSelectionMode}
					>
						<XIcon className="size-4" aria-hidden />
						{t("cancel")}
					</Button>
				</div>
			)}
			{loading ? (
				<output className="flex items-center justify-center py-12">
					<Spinner />
					<span className="sr-only">{t("loading")}</span>
				</output>
			) : failed ? (
				<div
					role="alert"
					className="flex flex-wrap items-center justify-center gap-3 py-10 text-sm"
				>
					{t("error")}
					<Button
						size="sm"
						variant="outline"
						onClick={refetchProjects}
					>
						{t("retry")}
					</Button>
				</div>
			) : !visibleProjects.length ? (
				<div className="mx-auto flex max-w-sm flex-col items-center gap-3 px-3 py-16 text-center">
					{empty ? (
						<FolderOpenIcon
							aria-hidden
							className="size-9 text-muted-foreground"
							strokeWidth={1.5}
						/>
					) : (
						<SearchIcon
							aria-hidden
							className="size-7 text-muted-foreground"
						/>
					)}
					<div className="space-y-1">
						<h2 className="text-base font-medium">
							{empty ? t("empty") : t("noResults")}
						</h2>
						<p className="text-sm leading-5 text-muted-foreground">
							{empty
								? canCreate
									? t("start")
									: t("requestAccess")
								: t("trySearch")}
						</p>
					</div>
					{empty ? (
						!ownerDeletedCount && createAction
					) : (
						<Button
							size="sm"
							variant="outline"
							onClick={() => {
								exitSelectionMode();
								void setParams({
									q: "",
									status: "all",
									page: 1,
								});
							}}
						>
							{t("reset")}
						</Button>
					)}
				</div>
			) : (
				<TooltipProvider>
					<div
						className={cn(
							"min-w-0",
							viewMode === "grid"
								? "grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
								: "divide-y divide-border border-y border-border",
						)}
					>
						{visibleProjects.map((project) => (
							<ProjectCard
								key={project.id}
								project={project}
								layout={viewMode}
								canDelete={ownerProjectIds.has(project.id)}
								belongsToProject={belongsToProject(project)}
								onUpdate={refetchProjects}
								isDeleted={isShowingDeleted}
								isSelectionMode={isSelectionMode}
								isSelected={selectedIds.has(project.id)}
								onSelect={handleSelect}
							/>
						))}
					</div>
				</TooltipProvider>
			)}
			{!loading && !failed && total > pageSize && (
				<Pagination
					totalItems={total}
					itemsPerPage={pageSize}
					currentPage={currentPage}
					onChangeCurrentPage={(page) => {
						exitSelectionMode();
						void setParams({ page });
					}}
				/>
			)}
			{showSharedProjects && (
				<section
					aria-labelledby="shared-projects-heading"
					className="space-y-4 border-t pt-8"
				>
					<div className="space-y-1">
						<h2
							id="shared-projects-heading"
							className="app-editorial-label"
						>
							{tShared("title")}
						</h2>
						<p className="text-muted-foreground text-sm">
							{tShared("description")}
						</p>
					</div>
					<TooltipProvider>
						<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
							{guestProjects.map((project) => (
								<ProjectCard
									key={project.id}
									project={project}
									onUpdate={refetchGuestProjects}
								/>
							))}
						</div>
					</TooltipProvider>
				</section>
			)}
		</div>
	);
}
