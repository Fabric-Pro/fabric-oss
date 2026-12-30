"use client";

import {
	useOrganizationId,
	useOrganizationSlug,
} from "@saas/organizations/hooks/use-organization-context";
import { ProjectFavoriteToggle } from "@saas/projects/components/ProjectFavoriteToggle";
import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { cn } from "@ui/lib";

import {
	ArchiveIcon,
	CheckCircle2Icon,
	FileTextIcon,
	FolderIcon,
	LayersIcon,
	MoreHorizontalIcon,
	PlayIcon,
	RotateCcwIcon,
	Trash2Icon,
	TrashIcon,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";

import { toast } from "sonner";

interface ProjectCardProps {
	layout?: "grid" | "list";
	project: {
		id: string;
		userId: string;
		name: string;
		description: string | null;
		status: string;
		projectTypes: string[];
		tags: string[] | null;
		color: string | null;
		icon: string | null;
		/** Caller-scoped favorite state (#1694). */
		isFavorite?: boolean;
		heroEmojis?: string[];
		heroImageUrl?: string | null;
		createdAt: Date | string;
		updatedAt: Date | string;
		deletedAt?: Date | string | null;
		scheduledPermanentDeleteAt?: Date | string | null;
		organization?: {
			id: string;
			slug: string | null;
			name: string;
		} | null;
		_count?: {
			documents: number;
			contexts: number;
		};
		members?: Array<{
			role: string;
		}>;
	};
	canDelete?: boolean;
	/** False for a project the caller reaches only through their organization role. */
	belongsToProject?: boolean;
	onUpdate: () => void;
	isDeleted?: boolean;
	isSelectionMode?: boolean;
	isSelected?: boolean;
	onSelect?: (id: string, selected: boolean) => void;
}

const statusDots = {
	DRAFT: "bg-muted-foreground",
	ACTIVE: "bg-success",
	COMPLETED: "bg-primary",
	ARCHIVED: "bg-muted-foreground",
};

export function ProjectCard({
	project,
	layout = "grid",
	canDelete = false,
	belongsToProject = true,
	onUpdate,
	isDeleted = false,
	isSelectionMode = false,
	isSelected = false,
	onSelect,
}: ProjectCardProps) {
	const t = useTranslations("projects.directory");
	const format = useFormatter();
	const queryClient = useQueryClient();
	const { confirm } = useConfirmationAlert();
	const organizationSlug = useOrganizationSlug();
	const organizationId = useOrganizationId();

	const basePath = project.organization?.slug
		? `/app/${project.organization.slug}/projects`
		: organizationSlug
			? `/app/${organizationSlug}/projects`
			: "/app/projects";

	const deleteMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.delete({
				id: project.id,
				organizationId: project.organization?.id ?? organizationId,
			});
		},
		onSuccess: () => {
			toast.success("Project moved to trash", {
				description: "You can restore it within 7 days.",
			});
			queryClient.invalidateQueries({
				queryKey: orpc.projects.list.key(),
			});
			onUpdate();
		},
		onError: (error) => {
			toast.error("Failed to delete project", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const restoreMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.restore({ id: project.id });
		},
		onSuccess: () => {
			toast.success("Project restored successfully");
			queryClient.invalidateQueries({
				queryKey: orpc.projects.list.key(),
			});
			onUpdate();
		},
		onError: (error) => {
			toast.error("Failed to restore project", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const permanentDeleteMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.permanentDelete({
				id: project.id,
			});
		},
		onSuccess: () => {
			toast.success("Project permanently deleted");
			queryClient.invalidateQueries({
				queryKey: orpc.projects.list.key(),
			});
			onUpdate();
		},
		onError: (error) => {
			toast.error("Failed to permanently delete project", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const updateStatusMutation = useMutation({
		mutationFn: async (
			status: "DRAFT" | "ACTIVE" | "COMPLETED" | "ARCHIVED",
		) => {
			return await orpcClient.projects.update({ id: project.id, status });
		},
		onSuccess: () => {
			toast.success("Project status updated");
			queryClient.invalidateQueries({
				queryKey: orpc.projects.list.key(),
			});
			onUpdate();
		},
		onError: (error) => {
			toast.error("Failed to update project", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const handleDelete = () => {
		confirm({
			title: "Delete Project",
			message: `Are you sure you want to delete "${project.name}"? The project will be moved to trash and automatically deleted after 7 days.`,
			confirmLabel: "Delete",
			cancelLabel: "Cancel",
			destructive: true,
			onConfirm: () => {
				deleteMutation.mutate();
			},
		});
	};

	const handleRestore = () => {
		restoreMutation.mutate();
	};

	const handlePermanentDelete = () => {
		confirm({
			title: "Permanently Delete Project",
			message: `Are you sure you want to PERMANENTLY delete "${project.name}"? This will delete all documents, contexts, and data. This action CANNOT be undone.`,
			confirmLabel: "Delete Forever",
			cancelLabel: "Cancel",
			destructive: true,
			onConfirm: () => {
				permanentDeleteMutation.mutate();
			},
		});
	};

	const getDaysUntilDeletion = () => {
		if (!project.scheduledPermanentDeleteAt) {
			return null;
		}
		const deleteDate = new Date(project.scheduledPermanentDeleteAt);
		const diffMs = deleteDate.getTime() - Date.now();
		return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
	};

	const daysUntilDeletion = isDeleted ? getDaysUntilDeletion() : null;
	const status = Object.hasOwn(statusDots, project.status)
		? (project.status as keyof typeof statusDots)
		: "DRAFT";
	const tags = project.tags ?? [];
	const href = `${basePath}/${encodeURIComponent(project.id)}`;
	const isRow = layout === "list";
	const canOpen = !isDeleted && !isSelectionMode;
	const sources = project._count?.contexts ?? 0;
	const documents = project._count?.documents ?? 0;
	const linkStyle =
		"relative inline-flex min-h-7 items-center gap-1.5 rounded text-muted-foreground transition-colors hover:text-foreground hover:underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring";

	return (
		<article
			className={cn(
				"group relative flex min-w-0 flex-col gap-3 bg-card p-4 transition-colors",
				isRow
					? "rounded-lg hover:bg-muted/40 gap-1.5"
					: "rounded-xl border border-border hover:border-muted-foreground/50",
				isSelected && "bg-muted",
			)}
		>
			<div className="flex min-w-0 flex-1 items-start gap-3">
				{isSelectionMode ? (
					<Checkbox
						className="mt-1"
						checked={isSelected}
						disabled={!canDelete}
						aria-label={t("selectProject", { name: project.name })}
						onCheckedChange={(checked) =>
							onSelect?.(project.id, checked === true)
						}
					/>
				) : (
					<div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
						<FolderIcon className="size-5" aria-hidden />
					</div>
				)}
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<h2 className="min-w-0 wrap-anywhere text-sm font-medium leading-5 text-foreground">
							{canOpen ? (
								<Link
									href={href}
									prefetch={false}
									className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-ring"
								>
									{project.name}
								</Link>
							) : (
								project.name
							)}
						</h2>
						{!isDeleted && (
							<span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
								<span
									className={cn(
										"size-1.5 rounded-full",
										statusDots[status],
									)}
									aria-hidden
								/>
								{t(status)}
							</span>
						)}
					</div>
					{project.description && (
						<p className="mt-1 line-clamp-2 wrap-anywhere text-[13px] leading-5 text-muted-foreground">
							{project.description}
						</p>
					)}
					{tags.length > 0 && (
						<div className="mt-2 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
							{tags.slice(0, 3).map((tag) => (
								<span
									key={tag}
									className="max-w-full truncate rounded-md bg-muted px-1.5 py-0.5"
								>
									{tag}
								</span>
							))}
							{tags.length > 3 && <span>+{tags.length - 3}</span>}
						</div>
					)}
				</div>
				{!isSelectionMode && (
					<div className="relative flex shrink-0 items-center">
						{canOpen && belongsToProject && (
							<ProjectFavoriteToggle
								projectId={project.id}
								projectName={project.name}
								isFavorite={project.isFavorite ?? false}
							/>
						)}
						{(!isDeleted || canDelete) && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label={t("actions", {
											name: project.name,
										})}
										className="text-muted-foreground"
									>
										<MoreHorizontalIcon
											className="size-4"
											aria-hidden
										/>
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent
									align="end"
									className="[&_svg]:size-4"
								>
									{isDeleted ? (
										<>
											<DropdownMenuItem
												onSelect={handleRestore}
												disabled={
													restoreMutation.isPending
												}
											>
												<RotateCcwIcon />
												{t("restore")}
											</DropdownMenuItem>
											<DropdownMenuItem
												className="text-destructive"
												onSelect={handlePermanentDelete}
												disabled={
													permanentDeleteMutation.isPending
												}
											>
												<Trash2Icon />
												{t("deleteForever")}
											</DropdownMenuItem>
										</>
									) : (
										<>
											<DropdownMenuItem asChild>
												<Link
													prefetch={false}
													href={href}
												>
													<FolderIcon />
													{t("open")}
												</Link>
											</DropdownMenuItem>
											{belongsToProject && (
												<>
													<DropdownMenuSeparator />
													{status !== "ACTIVE" && (
														<DropdownMenuItem
															onSelect={() =>
																updateStatusMutation.mutate(
																	"ACTIVE",
																)
															}
														>
															<PlayIcon />
															{t("activate")}
														</DropdownMenuItem>
													)}
													{status !== "COMPLETED" && (
														<DropdownMenuItem
															onSelect={() =>
																updateStatusMutation.mutate(
																	"COMPLETED",
																)
															}
														>
															<CheckCircle2Icon />
															{t("complete")}
														</DropdownMenuItem>
													)}
													{status !== "ARCHIVED" && (
														<DropdownMenuItem
															onSelect={() =>
																updateStatusMutation.mutate(
																	"ARCHIVED",
																)
															}
														>
															<ArchiveIcon />
															{t("archive")}
														</DropdownMenuItem>
													)}
												</>
											)}
											{canDelete && (
												<>
													<DropdownMenuSeparator />
													<DropdownMenuItem
														className="text-destructive"
														onSelect={handleDelete}
													>
														<TrashIcon />
														{t("trash")}
													</DropdownMenuItem>
												</>
											)}
										</>
									)}
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
				)}
			</div>
			<div
				className={cn(
					"flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground",
					isRow ? "pl-12" : "mt-auto border-t pt-2",
				)}
			>
				{isDeleted ? (
					<>
						{daysUntilDeletion !== null && (
							<span className="text-destructive">
								{daysUntilDeletion <= 0
									? t("soon")
									: t("days", { count: daysUntilDeletion })}
							</span>
						)}
						{canDelete && (
							<Button
								size="sm"
								variant="outline"
								onClick={handleRestore}
								loading={restoreMutation.isPending}
							>
								{t("restore")}
							</Button>
						)}
					</>
				) : (
					<>
						{canOpen && belongsToProject && status !== "DRAFT" && (
							<>
								<Link
									prefetch={false}
									className={linkStyle}
									href={`${href}?tab=context`}
									aria-label={t("openSources", {
										name: project.name,
									})}
								>
									<LayersIcon
										className="size-3.5"
										aria-hidden
									/>
									{sources
										? t("sources", { count: sources })
										: t("addContext")}
								</Link>
								{documents > 0 && (
									<Link
										prefetch={false}
										className={linkStyle}
										href={`${href}?tab=documents`}
										aria-label={t("openDocuments", {
											name: project.name,
										})}
									>
										<FileTextIcon
											className="size-3.5"
											aria-hidden
										/>
										{t("docs", { count: documents })}
									</Link>
								)}
							</>
						)}
						{!belongsToProject && <span>{t("reports")}</span>}
						{project.updatedAt && (
							<time
								className="ml-auto"
								dateTime={new Date(
									project.updatedAt,
								).toISOString()}
							>
								{format.relativeTime(
									new Date(project.updatedAt),
									new Date(),
								)}
							</time>
						)}
					</>
				)}
			</div>
		</article>
	);
}
