"use client";

import {
	DirectoryError,
	DirectoryPages,
	DirectorySearch,
	useDirectorySearch,
	useTemplateAccess,
} from "@saas/shared/components/DirectoryControls";
import { Spinner } from "@shared/components/Spinner";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { cn } from "@ui/lib";
import { FileStack, GridIcon, ListIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DeleteTemplateDialog } from "./DeleteTemplateDialog";
import { ExecuteTemplateDialog } from "./ExecuteTemplateDialog";
import { TemplateCard } from "./TemplateCard";
import { TemplatesHero } from "./TemplatesHero";

type ViewMode = "grid" | "list";

type TemplateParameter = {
	name: string;
	type: "string" | "number" | "boolean" | "url" | "selector" | "json";
	description?: string;
	required: boolean;
	defaultValue?: unknown;
};

type AutomationTemplate = {
	id: string;
	name: string;
	description: string | null;
	category: string | null;
	tags: string[];
	isPublic: boolean;
	useCount: number;
	lastUsedAt: Date | string | null;
	createdAt: Date | string;
	updatedAt: Date | string;
	version: number;
	parameters?: TemplateParameter[] | null;
};

type Props = {
	organizationId?: string;
};

export function TemplatesList({ organizationId }: Props) {
	const router = useRouter();
	const { basePath, ready, canManage } = useTemplateAccess(
		"automation",
		organizationId,
	);
	const { value, setValue, term, offset, setOffset } = useDirectorySearch();
	const [categoryFilter, setCategoryFilter] = useState<string>("all");
	const [visibilityFilter, setVisibilityFilter] = useState<string>("all");
	const [viewMode, setViewMode] = useState<ViewMode>("grid");

	// Dialog states
	const [executeTemplate, setExecuteTemplate] =
		useState<AutomationTemplate | null>(null);
	const [deleteTemplate, setDeleteTemplate] =
		useState<AutomationTemplate | null>(null);

	// Fetch templates
	const { data, isLoading, error, refetch } = useQuery(
		orpc.automationTemplates.list.queryOptions({
			enabled: ready,
			input: {
				organizationId,
				limit: 24,
				summary: true,
				offset,
				search: term || undefined,
				category:
					categoryFilter === "all"
						? undefined
						: categoryFilter.slice(9),
				visibility:
					visibilityFilter === "all"
						? undefined
						: visibilityFilter === "public"
							? "shared"
							: "private",
			},
		}),
	);
	if (!ready) {
		return <Spinner className="mx-auto my-10" />;
	}
	const templates = data?.templates ?? [];
	const categories = data?.categories ?? [];
	const filtered =
		term || categoryFilter !== "all" || visibilityFilter !== "all";
	return (
		<div className="space-y-5">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<TemplatesHero />
				{canManage && (
					<Button
						className="rounded-lg bg-foreground text-background hover:bg-foreground/90"
						size="sm"
						data-onboarding-target="automation-templates-new"
						onClick={() =>
							router.push(`${basePath}/automation-templates/new`)
						}
					>
						<PlusIcon className="size-4" /> New template
					</Button>
				)}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<div className="w-full sm:min-w-48 sm:flex-1">
					<DirectorySearch
						data-onboarding-target="automation-templates-search"
						label="Search templates"
						value={value}
						onChange={setValue}
					/>
				</div>
				{(categories.length > 0 || categoryFilter !== "all") && (
					<Select
						value={categoryFilter}
						onValueChange={(category) => {
							setOffset(0);
							setCategoryFilter(category);
						}}
					>
						<SelectTrigger
							aria-label="Template category"
							className="h-9 w-40 rounded-lg text-[13px]"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All categories</SelectItem>
							{categories.filter(Boolean).map((category) => (
								<SelectItem
									key={category}
									value={`category:${category}`}
								>
									{category}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}
				<Select
					value={visibilityFilter}
					onValueChange={(visibility) => {
						setOffset(0);
						setVisibilityFilter(visibility);
					}}
				>
					<SelectTrigger
						data-onboarding-target="automation-templates-visibility"
						aria-label="Template visibility"
						className="h-9 w-36 rounded-lg text-[13px]"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">All templates</SelectItem>
						<SelectItem value="private">Private</SelectItem>
						<SelectItem value="public">Shared</SelectItem>
					</SelectContent>
				</Select>
				<div className="ml-auto flex rounded-lg bg-muted p-0.5">
					{(["grid", "list"] as const).map((mode) => {
						const Icon = mode === "grid" ? GridIcon : ListIcon;
						return (
							<Button
								key={mode}
								variant="ghost"
								size="icon-sm"
								className="aria-pressed:bg-background aria-pressed:shadow-sm"
								aria-label={
									mode === "grid" ? "Grid view" : "List view"
								}
								aria-pressed={viewMode === mode}
								onClick={() => setViewMode(mode)}
							>
								<Icon className="size-4" />
							</Button>
						);
					})}
				</div>
			</div>
			{isLoading ? (
				<Spinner className="mx-auto my-10" />
			) : error ? (
				<DirectoryError name="templates" retry={() => void refetch()} />
			) : !templates.length ? (
				<div className="space-y-2 border-t py-16 text-center text-sm">
					<FileStack className="mx-auto mb-3 size-6 text-muted-foreground" />
					<p className="font-medium">
						{filtered
							? "No matching templates"
							: "No automation templates yet"}
					</p>
					{filtered ? (
						<Button
							size="sm"
							variant="ghost"
							onClick={() => {
								setOffset(0);
								setValue("");
								setCategoryFilter("all");
								setVisibilityFilter("all");
							}}
						>
							Clear filters
						</Button>
					) : (
						<p className="text-muted-foreground">
							{canManage
								? "Use New template to save your first set of browser steps."
								: "Templates shared by your team will appear here."}
						</p>
					)}
				</div>
			) : (
				<div
					className={cn(
						"grid grid-cols-1",
						viewMode === "grid"
							? "gap-3 md:grid-cols-2 lg:grid-cols-3"
							: "divide-y border-y",
					)}
				>
					{templates.map((template) => (
						<TemplateCard
							key={template.id}
							template={template}
							compact={viewMode === "list"}
							onExecute={
								canManage ? setExecuteTemplate : undefined
							}
							onDelete={setDeleteTemplate}
						/>
					))}
				</div>
			)}
			<DirectoryPages
				label="Template pages"
				limit={24}
				offset={offset}
				setOffset={setOffset}
				hasMore={data?.hasMore}
				loading={isLoading}
			/>
			{canManage && executeTemplate && (
				<LoadRun
					key={executeTemplate.id}
					template={executeTemplate}
					organizationId={organizationId}
					close={() => setExecuteTemplate(null)}
				/>
			)}
			{canManage && deleteTemplate && (
				<DeleteTemplateDialog
					onDeleted={() => {
						if (templates.length === 1 && offset > 0) {
							setOffset(offset - 24);
						}
					}}
					template={deleteTemplate}
					open
					onOpenChange={(open) => {
						if (!open) {
							setDeleteTemplate(null);
						}
					}}
					organizationId={organizationId}
				/>
			)}
		</div>
	);
}
function LoadRun({
	template,
	organizationId,
	close,
}: {
	template: AutomationTemplate;
	organizationId?: string;
	close: () => void;
}) {
	const { data, error, isFetching } = useQuery(
		orpc.automationTemplates.get.queryOptions({
			input: { id: template.id, organizationId },
			staleTime: 0,
			refetchOnMount: "always",
		}),
	);
	return (
		<ExecuteTemplateDialog
			template={{
				...template,
				parameters:
					isFetching || error
						? null
						: (data?.template.parameters as
								| TemplateParameter[]
								| null),
			}}
			loading={isFetching}
			unavailable={
				error
					? "Could not load this template."
					: !Array.isArray(data?.template.workflowSteps) ||
							!data.template.workflowSteps.length
						? "Add a step before running this template."
						: undefined
			}
			open
			onOpenChange={(open) => {
				if (!open) {
					close();
				}
			}}
			organizationId={organizationId}
		/>
	);
}
