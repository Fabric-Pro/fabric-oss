"use client";

import { useSession } from "@saas/auth/hooks/use-session";
import {
	DirectoryError,
	DirectoryPages,
	DirectorySearch,
	useDirectorySearch,
	useTemplateAccess,
} from "@saas/shared/components/DirectoryControls";
import { Spinner } from "@shared/components/Spinner";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Layers, PlusIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { AgentTemplateCard, categoryLabels } from "./AgentTemplateCard";
import { TemplatePreviewSheet } from "./TemplatePreviewSheet";

type Category = keyof typeof categoryLabels;
export function AgentTemplatesList({
	organizationId,
	basePath,
}: {
	organizationId: string;
	basePath: string;
}) {
	const { canManage } = useTemplateAccess("agent", organizationId);
	const { user } = useSession();
	const { value, setValue, term, offset, setOffset } = useDirectorySearch();
	const [category, setCategory] = useState<Category | "all">("all");
	const [selectedId, setSelectedId] = useState<string>();
	const { data, error, isLoading, refetch } = useQuery(
		orpc.agentTemplates.templates.list.queryOptions({
			input: {
				organizationId,
				limit: 24,
				offset,
				summary: true,
				search: term || undefined,
				category: category === "all" ? undefined : category,
			},
		}),
	);
	const preview = useQuery(
		orpc.agentTemplates.templates.get.queryOptions({
			input: { organizationId, slugOrId: selectedId ?? "" },
			enabled: !!selectedId,
		}),
	);
	const remove = useMutation(
		orpc.agentTemplates.templates.delete.mutationOptions({
			onSuccess: () => {
				toast.success("Template deleted");
				setSelectedId(undefined);
				void refetch();
			},
			onError: () => toast.error("Could not delete this template."),
		}),
	);
	const filtered = term || category !== "all";
	const templates = data?.templates ?? [];
	const selected = templates.find((t) => t.id === selectedId);
	const isAdmin = canManage && user?.role === "admin";
	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center gap-2">
				<div className="w-full sm:min-w-48 sm:flex-1">
					<DirectorySearch
						data-onboarding-target="agent-templates-search"
						label="Search templates"
						value={value}
						onChange={setValue}
					/>
				</div>
				<Select
					value={category}
					onValueChange={(v) => {
						setCategory(v as Category | "all");
						setOffset(0);
					}}
				>
					<SelectTrigger
						className="h-9 w-auto min-w-36 rounded-lg text-[13px]"
						data-onboarding-target="agent-templates-category-filter"
						aria-label="Template category"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">All categories</SelectItem>
						{Object.entries(categoryLabels).map(([key, label]) => (
							<SelectItem key={key} value={key}>
								{label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{isAdmin && (
					<Button asChild size="sm" variant="outline">
						<Link href={`${basePath}/new`}>New template</Link>
					</Button>
				)}
				{canManage && (
					<Button
						asChild
						data-onboarding-target="agent-templates-create-agent"
						size="sm"
						className="ml-auto rounded-lg bg-foreground text-background hover:bg-foreground/90"
					>
						<Link
							href={`${basePath.replace(/\/agent-templates$/, "/agents")}/create`}
						>
							<PlusIcon className="size-4" />
							New agent
						</Link>
					</Button>
				)}
			</div>
			{isLoading ? (
				<Spinner className="mx-auto my-10" />
			) : error ? (
				<DirectoryError name="templates" retry={() => void refetch()} />
			) : !templates.length ? (
				<div className="space-y-2 border-t py-16 text-center text-sm">
					<Layers className="mx-auto mb-3 size-6 text-muted-foreground" />
					<p className="font-medium">
						{filtered
							? "No matching templates"
							: "No agent templates yet"}
					</p>
					{filtered ? (
						<Button
							size="sm"
							variant="ghost"
							onClick={() => {
								setOffset(0);
								setValue("");
								setCategory("all");
							}}
						>
							Clear filters
						</Button>
					) : (
						<p className="text-muted-foreground">
							You can still create an agent from scratch.
						</p>
					)}
				</div>
			) : (
				<div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
					{templates.map((t) => (
						<AgentTemplateCard
							key={t.id}
							template={t}
							basePath={basePath}
							onClick={() => setSelectedId(t.id)}
							onDelete={
								isAdmin
									? (id) => {
											if (
												window.confirm(
													"Delete this template?",
												)
											) {
												remove.mutate({ id });
											}
										}
									: undefined
							}
						/>
					))}
				</div>
			)}
			<DirectoryPages
				label="Agent template pages"
				limit={24}
				offset={offset}
				setOffset={setOffset}
				hasMore={data?.hasMore}
				loading={isLoading}
			/>
			{selected && (
				<TemplatePreviewSheet
					canManage={canManage}
					open
					onOpenChange={(open) => {
						if (!open) {
							setSelectedId(undefined);
						}
					}}
					template={selected}
					basePath={basePath}
					instructions={
						preview.error ? (
							<DirectoryError
								name="instructions"
								retry={() => void preview.refetch()}
							/>
						) : preview.isLoading ? (
							"Loading instructions…"
						) : (
							preview.data?.template.instructions ||
							selected.description
						)
					}
				/>
			)}
		</div>
	);
}
