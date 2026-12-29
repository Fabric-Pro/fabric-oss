"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { Spinner } from "@shared/components/Spinner";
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
	ChevronRightIcon,
	CopyIcon,
	EditIcon,
	EyeIcon,
	LibraryIcon,
	Link2Icon,
	MoreVerticalIcon,
	TrashIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { usePromptDeletion } from "../hooks/use-prompt-deletion";
import { PromptDefaultBadge } from "./PromptDefaultBadge";
import { PromptFormatBadge } from "./PromptFormatBadge";
import { PromptPreviewSheet } from "./PromptPreviewSheet";
import { SetAsDefaultDialog } from "./SetAsDefaultDialog";

type Prompt = {
	id: string;
	name: string;
	description: string | null;
	scope: "SYSTEM" | "ORG" | "USER";
	/**
	 * Who owns the prompt. Required, not optional: the delete predicate cannot
	 * judge an ORG or USER prompt without them, and defaulting a missing owner
	 * to null would quietly withhold Delete on personal prompts that offer it
	 * today. `prompts.list` returns whole prompt rows, so both are already on
	 * the wire — this only names them.
	 */
	organizationId: string | null;
	userId: string | null;
	format:
		| "PLAIN_TEXT"
		| "MARKDOWN"
		| "HANDLEBARS"
		| "MUSTACHE"
		| "LIQUID"
		| "JINJA2";
	category: string | null;
	tags: string[];
	isPublic: boolean;
	usageCount: number;
	lastUsedAt: Date | string | null;
	createdAt: Date | string;
	updatedAt: Date | string;
	versions?: Array<{ id: string; version: number; content: string }>;
	isDefault?: boolean;
	isBound?: boolean;
	/** Tier the effective default came from; null when this is not the winner. */
	defaultScope?: "SYSTEM" | "ORG" | "USER" | null;
};

type Props = {
	prompts: Prompt[];
	onUpdate: () => void;
};

const scopes = { SYSTEM: "System", ORG: "Team", USER: "Personal" };

export function PromptsListView({ prompts, onUpdate }: Props) {
	const [selectedId, setSelectedId] = useState<string>();
	return (
		<div className="overflow-hidden rounded-lg border bg-card">
			<div
				aria-hidden
				className="hidden items-center gap-4 border-b bg-muted/30 pl-4 py-2 text-xs font-medium text-muted-foreground sm:flex"
			>
				<span className="flex-1 pl-7">Name</span>
				<span className="w-24">Scope</span>
				<span className="w-32">Updated</span>
				<span className="w-8" />
			</div>
			<ul className="divide-y">
				{prompts.map((prompt) => (
					<PromptListItem
						key={prompt.id}
						prompt={prompt}
						onUpdate={onUpdate}
						selected={selectedId === prompt.id}
						onSelect={() =>
							setSelectedId(
								selectedId === prompt.id
									? undefined
									: prompt.id,
							)
						}
					/>
				))}
			</ul>
		</div>
	);
}

function PromptListItem({
	prompt,
	onUpdate,
	onSelect,
	selected,
}: {
	prompt: Prompt;
	onUpdate: () => void;
	onSelect: () => void;
	selected: boolean;
}) {
	const label = scopes[prompt.scope];
	const region = useId();
	const version = prompt.versions?.[0];
	const updated = formatDistanceToNow(new Date(prompt.updatedAt), {
		addSuffix: true,
	});
	const router = useRouter();
	const { basePath: orgBasePath } = useOrganizationContext();
	const [setDefaultOpen, setSetDefaultOpen] = useState(false);
	const [previewOpen, setPreviewOpen] = useState(false);

	// Organization-aware base path for prompts
	const basePath = `${orgBasePath}/prompts`;
	// Edit and Delete were one question with one answer, and they are not the
	// same question. `isEditable` stays exactly what it was — repointing it at
	// the delete predicate would quietly turn Edit on for SYSTEM prompts, which
	// R3 forbids. Delete gets its own answer, from the shared hook every
	// listing surface asks (Fizzy #2328).
	const isEditable = prompt.scope !== "SYSTEM";
	const latestVersionId = version?.id;

	const deletion = usePromptDeletion({ prompt, onDeleted: onUpdate });

	const handleDuplicate = () => {
		router.push(`${basePath}/new?duplicateFrom=${prompt.id}`);
	};

	return (
		<li>
			<div className="flex min-w-0 items-center gap-2 pr-2 hover:bg-foreground/5">
				<button
					type="button"
					aria-label={`Preview ${prompt.name}`}
					aria-describedby={`${region}-meta`}
					aria-expanded={selected}
					aria-controls={selected ? region : undefined}
					onClick={onSelect}
					className="flex min-w-0 flex-1 items-center gap-4 py-3 pl-4 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
				>
					<span className="flex min-w-0 flex-1 items-center gap-3">
						<ChevronRightIcon
							aria-hidden
							className={`size-4 shrink-0 transition-transform motion-reduce:transition-none ${selected ? "rotate-90 text-foreground" : "text-muted-foreground"}`}
						/>
						<span className="min-w-0">
							<span
								className={
									selected
										? "block text-sm font-medium wrap-anywhere"
										: "block truncate text-sm font-medium"
								}
							>
								{prompt.name}
							</span>
							{!selected && prompt.description?.trim() && (
								<span className="mt-0.5 block truncate text-xs text-muted-foreground">
									{prompt.description}
								</span>
							)}
							<span
								id={`${region}-meta`}
								className="block text-xs text-muted-foreground sm:sr-only"
							>
								{label} · {updated}
							</span>
						</span>
					</span>
					<span className="hidden w-24 text-xs text-muted-foreground sm:block">
						{label}
					</span>
					<span className="hidden w-32 text-xs text-muted-foreground sm:block">
						{updated}
					</span>
				</button>
				<DropdownMenu>
					<DropdownMenuTrigger
						asChild
						onClick={(e) => e.stopPropagation()}
					>
						<Button
							variant="ghost"
							size="sm"
							{...deletion.triggerProps}
							className="size-8 shrink-0 p-0 text-muted-foreground"
						>
							{deletion.isPreparing ? (
								<Spinner className="motion-reduce:animate-none" />
							) : (
								<MoreVerticalIcon
									strokeWidth={2.5}
									className="h-4 w-4"
								/>
							)}
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuItem
							onClick={(e) => {
								e.stopPropagation();
								setPreviewOpen(true);
							}}
						>
							<EyeIcon className="mr-2 h-4 w-4" />
							Preview
						</DropdownMenuItem>
						{isEditable && (
							<DropdownMenuItem
								onClick={(e) => {
									e.stopPropagation();
									router.push(`${basePath}/${prompt.id}`);
								}}
							>
								<EditIcon className="mr-2 h-4 w-4" />
								Edit
							</DropdownMenuItem>
						)}
						<DropdownMenuItem
							onClick={(e) => {
								e.stopPropagation();
								handleDuplicate();
							}}
						>
							<CopyIcon className="mr-2 h-4 w-4" />
							Duplicate
						</DropdownMenuItem>
						{latestVersionId && (
							<DropdownMenuItem
								onClick={(e) => {
									e.stopPropagation();
									setSetDefaultOpen(true);
								}}
							>
								<Link2Icon className="mr-2 h-4 w-4" />
								Set as Default
							</DropdownMenuItem>
						)}
						<DropdownMenuItem
							onClick={(e) => {
								e.stopPropagation();
								router.push(
									`${basePath}/catalog?prompt=${prompt.id}`,
								);
							}}
						>
							<LibraryIcon className="mr-2 h-4 w-4" />
							View in Catalog
						</DropdownMenuItem>
						{deletion.canDelete && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem
									onClick={(e) => {
										e.stopPropagation();
										deletion.requestDelete();
									}}
									className="text-destructive"
								>
									<TrashIcon className="mr-2 h-4 w-4" />
									Delete
								</DropdownMenuItem>
							</>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			{selected && (
				<div id={region} className="space-y-3 px-4 pb-4 sm:pl-11">
					{prompt.description && (
						<p className="max-w-prose text-sm text-muted-foreground wrap-anywhere">
							{prompt.description}
						</p>
					)}
					<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						{version && <span>Version {version.version}</span>}
						<PromptDefaultBadge
							isDefault={prompt.isDefault}
							isBound={prompt.isBound}
							defaultScope={prompt.defaultScope}
						/>
						<PromptFormatBadge format={prompt.format} />
					</div>
					<div className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-3 text-sm leading-relaxed wrap-anywhere">
						{version?.content || "No instructions saved."}
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button size="sm" variant="outline" asChild>
							<Link
								href={`${basePath}/${prompt.id}`}
								prefetch={false}
							>
								Open prompt
							</Link>
						</Button>
						<Button size="sm" variant="ghost" asChild>
							<Link
								href={`${basePath}/new?duplicateFrom=${prompt.id}`}
								prefetch={false}
							>
								<CopyIcon aria-hidden className="size-3.5" />{" "}
								Make a copy
							</Link>
						</Button>
					</div>
				</div>
			)}
			{deletion.announcement}
			{/* Set as Default Dialog */}
			{latestVersionId && (
				<SetAsDefaultDialog
					open={setDefaultOpen}
					onOpenChange={setSetDefaultOpen}
					promptName={prompt.name}
					promptVersionId={latestVersionId}
					promptId={prompt.id}
					promptScope={prompt.scope}
					onSuccess={onUpdate}
				/>
			)}

			{/* Prompt Preview Sheet */}
			<PromptPreviewSheet
				open={previewOpen}
				onOpenChange={setPreviewOpen}
				promptId={prompt.id}
				onPromptUpdated={onUpdate}
			/>
		</li>
	);
}
