"use client";

import { useBasePath } from "@saas/organizations/hooks/use-organization-context";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { formatDistanceToNow } from "date-fns";
import {
	ArrowRightIcon,
	ClockIcon,
	GlobeIcon,
	LockIcon,
	MoreVerticalIcon,
	PencilIcon,
	PlayIcon,
	TrashIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";

type AutomationTemplate = {
	canEdit?: boolean;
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
};

type Props = {
	compact?: boolean;
	template: AutomationTemplate;
	onExecute?: (template: AutomationTemplate) => void;
	onDelete: (template: AutomationTemplate) => void;
};

export function TemplateCard({
	template,
	onExecute,
	onDelete,
	compact,
}: Props) {
	const router = useRouter();
	// Personal context resolves to `/app`, an organization to `/app/{slug}` —
	// so a card opened inside an organization stays inside it (Fizzy #1875 R11).
	const basePath = useBasePath();

	const shortDescription = template.description
		? template.description.length > 100
			? `${template.description.slice(0, 100)}...`
			: template.description
		: "No description provided";

	const lastUsed = template.lastUsedAt
		? formatDistanceToNow(new Date(template.lastUsedAt), {
				addSuffix: true,
			})
		: "Never used";

	return (
		<div
			className={
				compact
					? "flex flex-col gap-2 py-3 sm:flex-row sm:items-center"
					: "flex flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-muted-foreground/40"
			}
		>
			{/* Header */}
			<div
				className={
					compact
						? "flex items-center justify-between gap-3 sm:order-last"
						: "flex items-center justify-between px-4 pt-3 pb-2"
				}
			>
				<div className="flex items-center gap-2">
					{template.isPublic ? (
						<GlobeIcon className="h-4 w-4 text-muted-foreground" />
					) : (
						<LockIcon className="h-4 w-4 text-muted-foreground" />
					)}
					<span className="text-xs text-muted-foreground">
						{template.isPublic ? "Shared" : "Private"} · v
						{template.version}
					</span>
				</div>
				{onExecute && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={`Actions for ${template.name}`}
							>
								<MoreVerticalIcon
									strokeWidth={2.5}
									className="h-4 w-4"
								/>
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem
								onClick={() =>
									router.push(
										`${basePath}/automation-templates/${template.id}`,
									)
								}
							>
								<PencilIcon className="h-4 w-4 mr-2" />
								{template.canEdit !== true ? "View" : "Edit"}
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => onExecute(template)}
							>
								<PlayIcon className="h-4 w-4 mr-2" />
								Execute
							</DropdownMenuItem>
							{template.canEdit === true && (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										className="text-destructive"
										onClick={() => onDelete(template)}
									>
										<TrashIcon className="h-4 w-4 mr-2" />
										Delete
									</DropdownMenuItem>
								</>
							)}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>

			{/* Content */}
			<div
				className={
					compact
						? "flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center"
						: "flex flex-1 flex-col px-4 pb-4"
				}
			>
				<div className="min-w-0 flex-1">
					<h3 className="mb-1 font-medium text-sm line-clamp-1">
						{template.name}
					</h3>
					<p className="mb-3 line-clamp-2 text-muted-foreground text-sm">
						{shortDescription}
					</p>

					{/* Category & Tags */}
					<div
						className={
							compact ? "hidden" : "flex flex-wrap gap-1 mb-3"
						}
					>
						{template.category && (
							<Badge
								variant="secondary"
								className="font-sans text-xs"
							>
								{template.category}
							</Badge>
						)}
						{template.tags.slice(0, 2).map((tag) => (
							<Badge
								key={tag}
								variant="outline"
								className="font-sans text-xs"
							>
								{tag}
							</Badge>
						))}
						{template.tags.length > 2 && (
							<Badge
								variant="outline"
								className="font-sans text-xs"
							>
								+{template.tags.length - 2}
							</Badge>
						)}
					</div>

					{/* Stats */}
					<div
						className={
							compact
								? "hidden"
								: "flex items-center gap-4 text-xs text-muted-foreground mb-4"
						}
					>
						<span className="flex items-center gap-1">
							<PlayIcon className="h-3 w-3" />
							{template.useCount} runs
						</span>
						<span className="flex items-center gap-1">
							<ClockIcon className="h-3 w-3" />
							{lastUsed}
						</span>
					</div>

					{/* Actions */}
				</div>
				<div className="mt-auto flex gap-2 sm:my-auto">
					<Button
						variant="outline"
						size="sm"
						className="flex-1"
						onClick={() =>
							router.push(
								`${basePath}/automation-templates/${template.id}`,
							)
						}
					>
						View
						<ArrowRightIcon className="h-3 w-3 ml-1" />
					</Button>
					{onExecute && (
						<Button
							size="sm"
							className="flex-1 rounded-lg bg-foreground text-background hover:bg-foreground/90"
							onClick={() => onExecute(template)}
						>
							<PlayIcon className="h-3 w-3 mr-1" />
							Run
						</Button>
					)}
				</div>
			</div>
		</div>
	);
}
