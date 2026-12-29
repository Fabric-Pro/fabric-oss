"use client";

import { PageTourButton } from "@saas/get-started/components/PageTourButton";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import type { TabId } from "@saas/projects/lib/project-tabs";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@ui/lib";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	PencilIcon,
	PlusIcon,
	ServerCogIcon,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import {
	getDocumentMeta,
	getDocumentStatusView,
	getPipelineDocuments,
	isActiveDocument,
	isDocumentInFlight,
} from "../lib/document-pipeline";
import {
	DEFAULT_PROJECT_DELEGATION_PREFERENCES,
	loadProjectDelegationPreferences,
	type ProjectDelegationPreferences,
} from "../lib/implementation-session-labels";
import { OverviewShapeSection } from "./overview/OverviewShapeSection";
import { ProjectBrief } from "./overview/ProjectBrief";
import {
	ProjectSourceProgress,
	type TicketSyncFields,
} from "./overview/ProjectSourceProgress";
import {
	useOverviewEditRequests,
	useRememberedAboutOpen,
} from "./overview/useAboutSection";
import {
	type EditSection,
	ProjectSectionEditDialog,
} from "./ProjectSectionEditDialog";
import { ChunkingCheckPrompt } from "./rag-settings/ChunkingCheckPrompt";
import { useProjectReadiness } from "./readiness/ProjectReadinessProvider";
import { RepositoryImportPanel } from "./repository-import/RepositoryImportPanel";
import { navigateToProjectSettingsTab } from "./settings-tab-navigation";

type Project = TicketSyncFields & {
	id: string;
	name: string;
	tags?: string[] | null;
	description: string | null;
	projectTypes: string[];
	techStack: string[] | null;
	features: string[] | null;
	goals: string | null;
	documents: Array<{
		id: string;
		type: string;
		title: string;
		status: string;
		isActive?: boolean;
	}>;
	_count?: {
		documents: number;
		contexts: number;
	};
	/**
	 * Whether the stateful Overview (Fizzy #2188) is on for the project's
	 * organization, from `projects.get`. Off or absent renders today's block.
	 */
	overviewRefreshEnabled?: boolean;
};

type Props = {
	visibleTabs?: TabId[];
	project: Project;
	projectId: string;
	organizationId?: string | null;
	onProjectUpdated?: () => void;
	onNavigateToTab?: (tabId: TabId) => void;
};

/**
 * Small pencil that opens one section of the edit dialog. Quiet until hovered;
 * the label is for the accessibility tree.
 */
function EditButton({
	label,
	onClick,
}: {
	label: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-label={label}
			className="-m-1 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
		>
			<PencilIcon className="size-3.5" />
		</button>
	);
}

/** A labelled block inside a surface. Hairlines separate blocks, not boxes. */
function Block({
	label,
	action,
	children,
	className,
	...rest
}: {
	label: string;
	action?: ReactNode;
	children: ReactNode;
	className?: string;
	"data-onboarding-target"?: string;
}) {
	return (
		<div className={cn("py-4", className)} {...rest}>
			<div className="mb-2.5 flex items-center justify-between gap-3">
				<p className="text-sm font-medium text-foreground">{label}</p>
				{action}
			</div>
			{children}
		</div>
	);
}

/**
 * Chips with a cap. Past the cap a "+N more" chip expands the list; the same
 * information, a third of the height of a bulleted list.
 */
function Chips({
	items,
	empty,
	limit = 8,
}: {
	items: string[];
	empty: string;
	limit?: number;
}) {
	const [expanded, setExpanded] = useState(false);
	if (items.length === 0) {
		return <p className="text-sm text-muted-foreground">{empty}</p>;
	}
	const shown = expanded ? items : items.slice(0, limit);
	const hidden = items.length - shown.length;
	return (
		<div className="flex flex-wrap gap-1.5">
			{shown.map((item, index) => (
				<span
					key={`${item}-${index}`}
					className="app-soft-badge rounded-full px-2.5 py-1 text-xs text-foreground/80"
				>
					{item}
				</span>
			))}
			{hidden > 0 || expanded ? (
				<button
					type="button"
					onClick={() => setExpanded((open) => !open)}
					className="rounded-full border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					{expanded ? "Show fewer" : `+${hidden} more`}
				</button>
			) : null}
		</div>
	);
}

export function ProjectOverview({
	visibleTabs = [],
	project,
	projectId,
	organizationId,
	onProjectUpdated,
	onNavigateToTab,
}: Props) {
	const t = useTranslations("projectBrief");
	const showWork = visibleTabs.includes("stories");
	const showDecisions = visibleTabs.includes("decisions");
	const {
		basePath,
		organizationId: currentOrganization,
		isGuest,
		userRole,
		isResolvingOrganization,
	} = useOrganizationContext();
	const showSources =
		visibleTabs.includes("context") &&
		projectId === project.id &&
		currentOrganization === organizationId &&
		!isResolvingOrganization &&
		isGuest === false &&
		(userRole === "owner" || userRole === "admin" || userRole === "member");
	const readiness = useProjectReadiness();
	const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false);
	const [editSection, setEditSection] = useState<EditSection | null>(null);
	const [delegationPrefs, setDelegationPrefs] =
		useState<ProjectDelegationPreferences>(
			DEFAULT_PROJECT_DELEGATION_PREFERENCES,
		);

	useEffect(() => {
		setDelegationPrefs(loadProjectDelegationPreferences(project.id));
		const handlePrefsUpdated = (event: Event) => {
			const detail = (
				event as CustomEvent<{
					projectId: string;
					prefs: ProjectDelegationPreferences;
				}>
			).detail;
			if (detail?.projectId === project.id) {
				setDelegationPrefs(detail.prefs);
			}
		};
		window.addEventListener(
			"fabric-project-delegation-prefs-updated",
			handlePrefsUpdated,
		);
		return () => {
			window.removeEventListener(
				"fabric-project-delegation-prefs-updated",
				handlePrefsUpdated,
			);
		};
	}, [project.id]);

	const machines = useQuery({
		queryKey: ["remoteAgentServers", project.id, organizationId],
		queryFn: () =>
			orpcClient.codingRuns.remoteServers.list({
				projectId: project.id,
				organizationId,
			}),
		enabled: !!organizationId,
		retry: false,
	});
	const preferredMachine =
		machines.data?.preferredServerId ?? delegationPrefs.preferredServerId;
	const unavailableMachine = machines.data?.preferredServerUnavailable;
	const assigned =
		machines.isError || unavailableMachine
			? undefined
			: machines.data?.servers.find(
					(server) =>
						server.id === preferredMachine && !server.dormant,
				);
	const activeDocs = (project.documents ?? []).filter(isActiveDocument);

	// The brief, goals, features and stack were gathered once, at creation.
	// Once the project has documents it has moved past that moment, and this
	// detail folds up by default; the viewer's own choice, once made, wins.
	const [aboutOpen, setAboutOpen] = useRememberedAboutOpen(
		project.id,
		activeDocs.length === 0 && !showWork,
	);

	const overviewRefreshEnabled = project.overviewRefreshEnabled === true;
	// With the stateful Overview on, its own section takes these one-shot
	// requests and opens the item editor instead (Fizzy #2188).
	useOverviewEditRequests(
		project.id,
		(section) => {
			setAboutOpen(true);
			setEditSection(section);
		},
		!overviewRefreshEnabled,
	);
	const toggleAbout = () => setAboutOpen(!aboutOpen);

	// Document Pipeline: derive cards from the project's actual documents,
	// stably ordered and capped so the section never overflows.
	const { visible: pipelineDocs, hasMore: hasMoreDocs } =
		getPipelineDocuments(project.documents);

	// Count documents by status
	const completedDocs = activeDocs.filter(
		(doc) => doc.status === "COMPLETE",
	).length;
	/*
	 * One "Active" count rather than two summed at the point of display. It has
	 * to include QUEUED: a document whose generation has been accepted and is
	 * waiting on the project's own context work is neither ready nor untouched,
	 * and counting it under "Open" said the run had never been requested.
	 */
	const inFlightDocs = activeDocs.filter((doc) =>
		isDocumentInFlight(doc.status),
	).length;

	// Total strictly matches the number of active documents
	const totalDocs = activeDocs.length;
	const coveragePercent = totalDocs
		? Math.round((completedDocs / totalDocs) * 100)
		: 0;

	// Show the actual source counts, including zero when the project is new.
	const metrics = [
		{
			label: "Documents ready",
			value: totalDocs ? `${completedDocs}/${totalDocs}` : 0,
		},
		{ label: "Tech stack", value: project.techStack?.length || 0 },
		{ label: "Features", value: project.features?.length || 0 },
		{ label: "Context", value: project._count?.contexts || 0 },
	];

	const currentValues = {
		description: project.description ?? "",
		goals: project.goals ?? "",
		types: project.projectTypes,
		techStack: project.techStack ?? [],
		features: project.features ?? [],
	};

	return (
		<div className="@container/brief space-y-5 pt-2">
			<ChunkingCheckPrompt
				projectId={projectId}
				settingsHref={`${basePath}/projects/${projectId}?tab=settings&settingsTab=retrieval`}
			/>
			<RepositoryImportPanel
				projectId={projectId}
				organizationId={organizationId}
				onApplied={onProjectUpdated}
			/>
			{(project.goals ||
				project.description ||
				!!project.tags?.length) && (
				<div className="space-y-2">
					{(project.goals || project.description) && (
						<p className="line-clamp-3 max-w-prose break-words text-base leading-6 text-foreground">
							{project.goals?.trim() || project.description}
						</p>
					)}
					{!!project.tags?.length && (
						<div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
							{project.tags.map((tag) => (
								<span key={tag} className="break-all">
									{tag}
								</span>
							))}
						</div>
					)}
				</div>
			)}
			{organizationId &&
				onNavigateToTab &&
				(showWork || showDecisions) && (
					<ProjectBrief
						projectId={projectId}
						organizationId={organizationId}
						navigate={onNavigateToTab}
						showWork={showWork}
						showDecisions={showDecisions}
					/>
				)}
			<div className="grid gap-5 border-t border-border pt-4 @3xl/brief:grid-cols-5 @3xl/brief:gap-10">
				<section
					data-onboarding-target="overview-readiness"
					className="min-w-0 @3xl/brief:col-span-3"
				>
					<div className="flex items-center gap-1.5">
						<p className="text-sm font-semibold">
							Document coverage
						</p>
						<PageTourButton pageId="overview" />
					</div>
					{totalDocs > 0 && (
						<div className="mt-2 flex items-center gap-3">
							<progress
								aria-label="Document coverage"
								value={completedDocs}
								max={totalDocs}
								className="h-1 w-24 accent-foreground"
							/>
							<p className="text-xs text-muted-foreground">
								{t("progress", {
									percent: coveragePercent,
									active: inFlightDocs,
								})}
							</p>
						</div>
					)}
					{/* The four counts the AI works from, on the same surface. */}
					<div data-onboarding-target="overview-metrics">
						<dl className="mt-3 grid grid-cols-2 gap-3 @lg/brief:grid-cols-4">
							{metrics.map((metric) => (
								<div key={metric.label}>
									<dt className="text-xs text-muted-foreground">
										{metric.label}
									</dt>
									<dd className="text-sm font-medium tabular-nums text-foreground">
										{metric.value}
									</dd>
								</div>
							))}
						</dl>
						{showSources && organizationId && (
							<ProjectSourceProgress
								key={JSON.stringify([
									organizationId,
									projectId,
									project._count?.contexts,
								])}
								projectId={projectId}
								organizationId={organizationId}
								basePath={basePath}
								sourceCount={project._count?.contexts ?? 0}
								completeDocuments={
									visibleTabs.includes("documents")
										? completedDocs
										: 0
								}
								tickets={showWork ? project : {}}
							/>
						)}
					</div>
				</section>

				{/* Document pipeline */}
				<section
					className="min-w-0 @3xl/brief:col-span-2"
					data-onboarding-target="overview-pipeline"
				>
					<p className="mb-3 text-sm font-semibold">
						Document pipeline
					</p>
					{pipelineDocs.length === 0 ? (
						<div className="text-left">
							<p className="text-sm font-medium text-foreground">
								No documents yet
							</p>
							<p className="mt-1 text-xs text-muted-foreground">
								Generate or add planning documents to track
								readiness here.
							</p>
						</div>
					) : (
						// Each row carries its own vertical padding so that the whole
						// row, not just its text, is the link. The negative margin
						// takes back the first row's top and the last row's bottom.
						<ul className="-my-3 divide-y divide-border">
							{pipelineDocs.map((doc) => {
								const meta = getDocumentMeta(doc.type);
								const DocIcon = meta.icon;
								const statusView = getDocumentStatusView(
									doc.status,
								);
								const isComplete =
									statusView.tone === "complete";
								const isActive = statusView.tone === "active";
								// A failed generation may have left nothing to
								// open, and the Documents tab does not open such
								// a card either. There is no word count here to
								// tell the two apart, so a failed document is
								// not a link.
								const canOpen = doc.status !== "FAILED";
								const rowClassName =
									"flex items-center gap-3 py-3";

								const row = (
									<>
										<div
											className={cn(
												"flex size-8 shrink-0 items-center justify-center rounded-lg border",
												isComplete
													? meta.tileColor
													: "border-border bg-muted",
											)}
										>
											<DocIcon
												className={cn(
													"size-4",
													isComplete
														? meta.iconColor
														: "text-muted-foreground",
												)}
											/>
										</div>
										<div className="min-w-0 flex-1">
											<p className="truncate text-sm font-medium text-foreground group-hover/row:underline">
												{doc.title}
											</p>
											<p className="text-xs text-muted-foreground">
												{meta.label}
											</p>
										</div>
										<span
											className={cn(
												"shrink-0 text-xs",
												isComplete
													? "text-success"
													: isActive
														? "text-foreground"
														: "text-muted-foreground",
											)}
										>
											{statusView.label}
										</span>
									</>
								);

								return (
									<li key={doc.id}>
										{canOpen ? (
											<Link
												href={`${basePath}/projects/${projectId}/documents/${doc.id}`}
												className={cn(
													rowClassName,
													"group/row rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
												)}
											>
												{row}
											</Link>
										) : (
											<div className={rowClassName}>
												{row}
											</div>
										)}
									</li>
								);
							})}
						</ul>
					)}
					{hasMoreDocs && (
						<button
							type="button"
							onClick={() => onNavigateToTab?.("documents")}
							className="mt-4 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
						>
							View more
						</button>
					)}
				</section>
			</div>

			{/* About this project: the facts gathered at creation. A summary
			    row is always on screen; the detail opens on demand and the
			    choice is remembered per project. */}
			{overviewRefreshEnabled ? (
				<OverviewShapeSection
					project={project}
					projectId={projectId}
					organizationId={organizationId}
					onNavigateToTab={onNavigateToTab}
				/>
			) : (
				<section className="border-t border-border">
					<div className="flex items-start gap-3 pt-4 pb-2">
						<button
							type="button"
							onClick={toggleAbout}
							aria-expanded={aboutOpen}
							aria-controls="project-about-detail"
							className="flex min-w-0 flex-1 flex-col gap-1.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
						>
							<span className="flex items-center gap-2">
								<span className="text-sm font-semibold">
									About this project
								</span>
								<ChevronDownIcon
									aria-hidden="true"
									className={cn(
										"size-3.5 text-muted-foreground transition-transform",
										aboutOpen && "rotate-180",
									)}
								/>
							</span>
							<span
								className={cn(
									"text-sm leading-6 text-foreground/85",
									!aboutOpen && "line-clamp-1",
									!project.description &&
										"text-muted-foreground",
								)}
							>
								{project.description || "No description yet."}
							</span>
						</button>
						<EditButton
							label="Edit project brief"
							onClick={() => setEditSection("description")}
						/>
					</div>
					{!aboutOpen ? (
						<div className="flex flex-wrap items-center gap-1.5">
							{project.projectTypes.map((type) => (
								<span
									key={type}
									className="app-soft-badge rounded-full px-2.5 py-1 text-xs text-foreground/80"
								>
									{type}
								</span>
							))}
							{/* These two carry the onboarding anchors while the
						    detail is folded, so a "Show me" still lands on the
						    right fact and opening it takes one click. */}
							<button
								type="button"
								onClick={toggleAbout}
								data-onboarding-target="overview-tech-stack"
								className="rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								{project.techStack?.length || 0} technologies
							</button>
							<span
								aria-hidden="true"
								className="text-muted-foreground"
							>
								·
							</span>
							<button
								type="button"
								onClick={toggleAbout}
								data-onboarding-target="overview-feature-snapshot"
								className="rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								{project.features?.length || 0} features
							</button>
							{!project.goals ? (
								<>
									<span
										aria-hidden="true"
										className="text-muted-foreground"
									>
										·
									</span>
									<button
										type="button"
										onClick={() => setEditSection("goals")}
										className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
									>
										<PlusIcon className="size-3" />
										Add goals
									</button>
								</>
							) : null}
						</div>
					) : (
						<div
							id="project-about-detail"
							className="divide-y divide-border border-t border-border px-5 sm:px-6"
						>
							{project.description &&
							project.description.length > 220 ? (
								<div className="py-3">
									<button
										type="button"
										onClick={() =>
											setIsDescriptionExpanded(
												!isDescriptionExpanded,
											)
										}
										className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
									>
										{isDescriptionExpanded ? (
											<>
												<ChevronUpIcon className="size-4" />
												Show less of the description
											</>
										) : (
											<>
												<ChevronDownIcon className="size-4" />
												Show the full description
											</>
										)}
									</button>
									{isDescriptionExpanded ? (
										<p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-foreground/85">
											{project.description}
										</p>
									) : null}
								</div>
							) : null}

							<Block
								label="Goals"
								action={
									<EditButton
										label="Edit goals"
										onClick={() => setEditSection("goals")}
									/>
								}
							>
								{project.goals ? (
									<p className="text-sm leading-6 text-foreground/85">
										{project.goals}
									</p>
								) : (
									<button
										type="button"
										onClick={() => setEditSection("goals")}
										className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
									>
										<PlusIcon className="size-3.5" />
										Add goals to anchor the delivery outcome
									</button>
								)}
							</Block>

							<Block
								label="Features"
								data-onboarding-target="overview-feature-snapshot"
								action={
									<EditButton
										label="Edit features"
										onClick={() =>
											setEditSection("features")
										}
									/>
								}
							>
								<Chips
									items={project.features ?? []}
									empty="No features planned yet."
									limit={6}
								/>
							</Block>

							<div className="grid gap-x-8 sm:grid-cols-[200px_minmax(0,1fr)]">
								<Block
									label="Project types"
									action={
										<EditButton
											label="Edit project types"
											onClick={() =>
												setEditSection("types")
											}
										/>
									}
								>
									<Chips
										items={project.projectTypes}
										empty="No project types selected yet."
									/>
								</Block>
								<Block
									label="Tech stack"
									className="border-t border-border sm:border-t-0"
									data-onboarding-target="overview-tech-stack"
									action={
										<EditButton
											label="Edit tech stack"
											onClick={() =>
												setEditSection("techStack")
											}
										/>
									}
								>
									<Chips
										items={project.techStack ?? []}
										empty="No tech stack recorded yet."
									/>
								</Block>
							</div>
						</div>
					)}
				</section>
			)}

			{/* Quiet Agent Runtime summary — full configuration lives in Settings -> Agent Runtime */}
			<section
				aria-label="Agent runtime"
				className="border-t border-border py-3 pr-10"
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
						<span className="inline-flex items-center gap-1.5 font-medium text-foreground">
							<ServerCogIcon className="size-3.5 text-primary" />
							Machines &amp; execution
						</span>
						<span className="text-muted-foreground">
							{machines.isFetching && !machines.data
								? "Loading…"
								: machines.isError
									? "Could not load machines"
									: !preferredMachine && !unavailableMachine
										? "No machine selected"
										: assigned
											? assigned.name +
												" · " +
												(assigned.scope === "TEAM"
													? "Team"
													: "Personal")
											: "Selected machine unavailable"}
						</span>
					</div>
					<button
						type="button"
						onClick={() => {
							navigateToProjectSettingsTab(
								projectId,
								"agent-runtime",
							);
							onNavigateToTab?.("settings");
						}}
						className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						Manage remote servers
					</button>
				</div>
			</section>

			{/* Edit dialogs */}
			<ProjectSectionEditDialog
				projectId={projectId}
				organizationId={organizationId}
				section={editSection}
				currentValues={currentValues}
				onClose={() => setEditSection(null)}
				onSaved={() => {
					onProjectUpdated?.();
					void readiness?.refetch();
				}}
			/>
		</div>
	);
}
