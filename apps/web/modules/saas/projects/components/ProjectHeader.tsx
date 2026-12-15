"use client";

import { useBasePath } from "@saas/organizations/hooks";
import { ProjectFavoriteToggle } from "@saas/projects/components/ProjectFavoriteToggle";
import { ProjectReadinessIndicator } from "@saas/projects/components/readiness/ProjectReadinessIndicator";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { Button } from "@ui/components/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import {
	ChevronRightIcon,
	EditIcon,
	FileTextIcon,
	FolderIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ProjectPresenceBar } from "./ProjectPresenceBar";
import { ProjectTitleInlineEdit } from "./ProjectTitleInlineEdit";

type Project = {
	id: string;
	name: string;
	description: string | null;
	status: string;
	projectTypes: string[];
	icon: string | null;
	color: string | null;
	tags: string[] | null;
	techStack: string[] | null;
	features: string[] | null;
	goals: string | null;
	heroImageUrl?: string | null;
	heroEmojis?: string[];
	/** Caller-scoped favorite state (#1694). */
	isFavorite?: boolean;
	createdAt: Date | string;
	updatedAt: Date | string;
	_count?: {
		documents: number;
		contexts: number;
	};
};

type Props = {
	project: Project;
	currentUserId?: string;
	organizationId?: string | null;
	canEdit?: boolean;
	compact?: boolean;
};

export function ProjectHeader({
	project,
	currentUserId,
	organizationId,
	canEdit,
	compact = false,
}: Props) {
	const tTooltip = useTranslations("tooltips.projectHeader");
	const router = useRouter();
	const basePath = useBasePath() || "/app";

	const simplifiedCreation = useFeatureFlag("SIMPLIFIED_PROJECT_CREATION");

	function handleEditProject() {
		// With the simplified creation flow on, an ACTIVE project goes to the
		// edit screen — the same four fields the creation form asks for, put to
		// a project that already exists. A DRAFT still resumes in the creation
		// flow either way, because it has never been created.
		if (simplifiedCreation && project.status !== "DRAFT") {
			router.push(`${basePath}/projects/${project.id}/edit`);
			return;
		}

		// For DRAFT projects, omit `step` so the wizard restores the user's
		// last step from server-side wizardState. For ACTIVE projects there's
		// no wizardState and editing always starts from the Brief step.
		const target =
			project.status === "DRAFT"
				? `${basePath}/projects/new?projectId=${project.id}`
				: `${basePath}/projects/new?step=1&projectId=${project.id}`;
		router.push(target);
	}

	return (
		<section className="space-y-2.5">
			{/* Identity row: title · status · meta · actions — one compact line
			    that lets the page below breathe (replaces the tall hero card). */}
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
				{compact && (
					<Link
						href={`${basePath}/projects`}
						className="inline-flex items-center gap-2 rounded text-[0.8125rem] text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
					>
						Projects{" "}
						<ChevronRightIcon className="size-3.5" aria-hidden />
					</Link>
				)}
				<h1
					className={
						compact
							? "min-w-0 max-w-full text-base font-semibold tracking-tight [overflow-wrap:anywhere]"
							: "min-w-0 max-w-full text-lg font-semibold tracking-tight text-foreground [overflow-wrap:anywhere]"
					}
				>
					<ProjectTitleInlineEdit
						projectId={project.id}
						organizationId={organizationId}
						name={project.name}
						canEdit={canEdit ?? false}
						renderDisplay={(name) => (
							<span className="text-foreground">{name}</span>
						)}
						inputClassName="h-9 bg-transparent text-lg font-semibold border-primary/40"
					/>
				</h1>

				{!compact && <ProjectReadinessIndicator compact />}

				{!compact &&
					(project._count || project.projectTypes.length > 0) && (
						<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
							{project._count && (
								<>
									<span className="flex items-center gap-1.5 text-muted-foreground text-sm">
										<FileTextIcon className="size-3.5" />
										{project._count.documents} document
										{project._count.documents !== 1
											? "s"
											: ""}
									</span>
									<span className="flex items-center gap-1.5 text-muted-foreground text-sm">
										<FolderIcon className="size-3.5" />
										{project._count.contexts} context
										{project._count.contexts !== 1
											? "s"
											: ""}
									</span>
								</>
							)}
							{project.projectTypes.map((type) => (
								<span
									key={type}
									className="app-soft-badge rounded-sm px-2 py-0.5 text-xs"
								>
									{type}
								</span>
							))}
						</div>
					)}
				{/* Presence + actions */}
				<div className="ml-auto flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-end max-sm:[&>button:first-child]:mr-auto max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11">
					{compact && <ProjectReadinessIndicator inlineSetup />}
					{/* Quick-access favorite (#1694). Not gated by `canEdit` —
					    favoriting is a per-user preference, not a project edit,
					    so a viewer must be able to do it. Always visible here
					    rather than hover-revealed: this cluster has no hover
					    group and the header is not a click target. */}
					<ProjectFavoriteToggle
						projectId={project.id}
						projectName={project.name}
						isFavorite={project.isFavorite ?? false}
						variant="inline"
					/>
					{currentUserId && (
						<ProjectPresenceBar currentUserId={currentUserId} />
					)}
					{canEdit && (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant={compact ? "ghost" : "outline"}
									size="sm"
									onClick={handleEditProject}
									className={
										compact
											? "size-8 p-0 text-muted-foreground"
											: "gap-2"
									}
								>
									<EditIcon className="size-4" />
									<span
										className={
											compact ? "sr-only" : undefined
										}
									>
										Edit Project
									</span>
								</Button>
							</TooltipTrigger>
							<TooltipContent>
								{/* The wizard's copy names the repository link and
							    integrations, which the edit screen does not
							    touch — they moved to the project's own tabs and
							    settings. Wrong copy under the new flow, right
							    copy under the old one, so it follows the same
							    switch the button's destination does. */}
								{tTooltip(
									simplifiedCreation &&
										project.status !== "DRAFT"
										? "editProjectBasics"
										: "editProject",
								)}
							</TooltipContent>
						</Tooltip>
					)}
				</div>
			</div>

			{/* Description — single truncated line, only when present */}
			{!compact && project.description && (
				<p className="line-clamp-1 max-w-3xl text-muted-foreground text-sm">
					{project.description}
				</p>
			)}

			{/* Tags */}
			{!compact && project.tags && project.tags.length > 0 && (
				<div className="flex flex-wrap gap-2">
					{project.tags.map((tag) => (
						<span
							key={tag}
							className="app-soft-badge rounded-sm px-2 py-0.5 text-xs"
						>
							{tag}
						</span>
					))}
				</div>
			)}
		</section>
	);
}
