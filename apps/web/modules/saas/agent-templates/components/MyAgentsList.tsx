"use client";

import { getCategoryIcon } from "@saas/agents/lib/category-icons";
import { buildAgentInstanceChatHref } from "@saas/agents/lib/fabric-agent-links";
import {
	DirectoryError,
	DirectoryPages,
	DirectorySearch,
	useDirectorySearch,
	useTemplateAccess,
} from "@saas/shared/components/DirectoryControls";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { RobotIcon } from "@saas/shared/components/icons/RobotIcon";
import { Spinner } from "@shared/components/Spinner";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@ui/components/table";
import { cn } from "@ui/lib";
import { formatDistanceToNow } from "date-fns";
import {
	EditIcon,
	MoreVerticalIcon,
	PlayIcon,
	PlusIcon,
	TrashIcon,
} from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";

type Props = {
	organizationId?: string;
	basePath?: string;
};

export function MyAgentsList({
	organizationId,
	basePath = "/app/agent-templates",
}: Props) {
	const { canManage } = useTemplateAccess("agent", organizationId);
	const unifiedAgentInterface = useFeatureFlag("UNIFIED_AGENT_INTERFACE");
	const {
		value,
		setValue,
		term: debouncedSearch,
		offset,
		setOffset,
	} = useDirectorySearch();
	const createAgentPath = `${basePath.replace(/\/agent-templates$/, "/agents")}/create`;

	const { data, error, isLoading, refetch } = useQuery(
		orpc.agentTemplates.instances.list.queryOptions({
			input: {
				organizationId: organizationId ?? null,
				limit: 50,
				offset,
				search: debouncedSearch || undefined,
			},
		}),
	);

	const deleteMutation = useMutation(
		orpc.agentTemplates.instances.delete.mutationOptions({
			onSuccess: () => {
				toast.success("Agent deleted");
				refetch();
			},
			onError: () => {
				toast.error("Failed to delete agent");
			},
		}),
	);

	const instances = data?.instances ?? [];

	const handleDelete = (id: string) => {
		if (window.confirm("Are you sure you want to delete this agent?")) {
			const instance = data?.instances.find((item) => item.id === id);
			deleteMutation.mutate({
				id,
				organizationId:
					(instance ? instance.organizationId : organizationId) ??
					undefined,
			});
		}
	};

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center gap-2">
				<DirectorySearch
					label="Search agents"
					data-onboarding-target="my-agents-search"
					value={value}
					onChange={setValue}
				/>
				{canManage && (
					<Button
						asChild
						size="sm"
						className="rounded-lg bg-foreground text-background hover:bg-foreground/90"
					>
						<Link href={createAgentPath}>
							<PlusIcon className="size-4" />
							New agent
						</Link>
					</Button>
				)}
			</div>
			{isLoading ? (
				<Spinner className="mx-auto my-10" />
			) : error ? (
				<DirectoryError name="agents" retry={() => void refetch()} />
			) : instances.length === 0 ? (
				<div className="space-y-3 border-t py-16 text-center text-sm">
					<RobotIcon className="mx-auto size-6 text-muted-foreground" />
					<p>
						{debouncedSearch
							? "No matching agents"
							: "No agents yet"}
					</p>
					<Link
						className="text-[13px] underline underline-offset-4"
						href={basePath}
					>
						Browse templates
					</Link>
				</div>
			) : (
				<div className="overflow-x-auto rounded-lg border">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Agent</TableHead>
								<TableHead>Template</TableHead>
								<TableHead>Status</TableHead>
								<TableHead>Runs</TableHead>
								<TableHead>Last Run</TableHead>
								<TableHead className="w-[50px]" />
							</TableRow>
						</TableHeader>
						<TableBody>
							{instances.map((instance: any) => (
								<TableRow key={instance.id}>
									<TableCell>
										<div className="flex items-center gap-3">
											{(() => {
												const {
													icon: CategoryIcon,
													gradient,
												} = getCategoryIcon(
													instance.template?.category,
												);
												return (
													<div
														className={cn(
															"w-10 h-10 rounded-lg bg-gradient-to-br flex items-center justify-center shadow-sm flex-shrink-0",
															gradient,
														)}
													>
														<CategoryIcon className="h-5 w-5 text-white" />
													</div>
												);
											})()}
											<div>
												{canManage ? (
													<Link
														href={`${basePath.replace(/\/agent-templates$/, "")}/agents/${instance.id}`}
														className="font-medium hover:text-primary"
													>
														{instance.name}
													</Link>
												) : (
													<span className="font-medium">
														{instance.name}
													</span>
												)}
												{instance.description && (
													<p className="text-sm text-muted-foreground line-clamp-1">
														{instance.description}
													</p>
												)}
											</div>
										</div>
									</TableCell>
									<TableCell>
										<Badge variant="secondary">
											{instance.template?.displayName ||
												"Custom"}
										</Badge>
									</TableCell>
									<TableCell>
										<Badge
											variant={
												instance.status === "ACTIVE"
													? "default"
													: "secondary"
											}
											className={
												instance.status === "ACTIVE"
													? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400"
													: ""
											}
										>
											{instance.status === "ACTIVE"
												? "Active"
												: instance.status === "ARCHIVED"
													? "Archived"
													: instance.status ===
															"DRAFT"
														? "Draft"
														: (instance.status ??
															"Unknown")}
										</Badge>
									</TableCell>
									<TableCell>
										<span className="text-muted-foreground">
											{instance.runCount || 0}
										</span>
									</TableCell>
									<TableCell>
										<span className="text-sm text-muted-foreground">
											{instance.lastRunAt
												? formatDistanceToNow(
														new Date(
															instance.lastRunAt,
														),
														{
															addSuffix: true,
														},
													)
												: "Never"}
										</span>
									</TableCell>
									<TableCell>
										<DropdownMenu>
											<DropdownMenuTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													aria-label={`Actions for ${instance.name}`}
													className="h-8 w-8"
												>
													<MoreVerticalIcon
														strokeWidth={2.5}
														className="h-4 w-4"
													/>
												</Button>
											</DropdownMenuTrigger>
											<DropdownMenuContent align="end">
												{canManage && (
													<DropdownMenuItem asChild>
														<Link
															href={`${basePath.replace(/\/agent-templates$/, "")}/agents/${instance.id}`}
														>
															<EditIcon className="mr-2 h-4 w-4" />
															Edit
														</Link>
													</DropdownMenuItem>
												)}
												<DropdownMenuItem asChild>
													<Link
														href={buildAgentInstanceChatHref(
															{
																basePath:
																	basePath.replace(
																		/\/agent-templates$/,
																		"",
																	),
																instance,
																unifiedAgentInterface,
															},
														)}
													>
														<PlayIcon className="mr-2 h-4 w-4" />
														Start Chat
													</Link>
												</DropdownMenuItem>
												{canManage && (
													<>
														<DropdownMenuSeparator />
														<DropdownMenuItem
															onClick={() =>
																handleDelete(
																	instance.id,
																)
															}
															className="text-destructive"
														>
															<TrashIcon className="mr-2 h-4 w-4" />
															Delete
														</DropdownMenuItem>
													</>
												)}
											</DropdownMenuContent>
										</DropdownMenu>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			)}
			<DirectoryPages
				label="Agent pages"
				offset={offset}
				setOffset={setOffset}
				limit={50}
				hasMore={data?.hasMore}
				loading={isLoading}
			/>
		</div>
	);
}
