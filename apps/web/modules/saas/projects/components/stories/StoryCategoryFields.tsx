"use client";

import {
	findCategoryValueMatch,
	parseCategoryTag,
} from "@repo/utils/story-category";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@ui/components/command";
import { Label } from "@ui/components/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { cn } from "@ui/lib";
import {
	CheckIcon,
	LayersIcon,
	Loader2Icon,
	PlusIcon,
	SparklesIcon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { orpcClient } from "../../../../shared/lib/orpc-client";
import {
	type StoryCategory,
	type StoryCategoryValue,
	useStoryCategories,
} from "../../hooks/useStoryCategories";
import { StoryTagEditor } from "./StoryTagEditor";

type Tag = { id: string; value: string };

type Props = {
	projectId: string;
	storyId: string;
	organizationId: string | null;
	tags: Tag[];
	categories: StoryCategory[];
	canEdit: boolean;
	onChanged: () => void;
};

/** The catalog values a work item carries for one category, from its tags. */
export function storyValuesForCategory(
	tags: readonly Tag[],
	category: StoryCategory,
): StoryCategoryValue[] {
	const out: StoryCategoryValue[] = [];
	for (const tag of tags) {
		const parsed = parseCategoryTag(tag.value);
		if (parsed?.key !== category.key) {
			continue;
		}
		const value = findCategoryValueMatch(category.values, parsed.text);
		if (value && !out.some((v) => v.id === value.id)) {
			out.push(value);
		}
	}
	return out;
}

/** Refresh the work item and the roadmap after its categories change. */
function useInvalidateStory(
	projectId: string,
	storyId: string,
	organizationId: string | null,
) {
	const queryClient = useQueryClient();
	return () => {
		void queryClient.invalidateQueries({
			queryKey: orpc.projects.stories.get.queryKey({
				input: { projectId, storyId, organizationId },
			}),
		});
		void queryClient.invalidateQueries({
			queryKey: orpc.projects.stories.board.queryKey({
				input: { projectId, organizationId },
			}),
		});
	};
}

/**
 * "Fill with AI": choose this work item's category values by each category's
 * instruction, reading the item and the project's context. Values a person
 * set stay as they are.
 */
function FillWithAiButton({
	projectId,
	storyId,
	organizationId,
	categories,
	onChanged,
}: Props) {
	const invalidateStory = useInvalidateStory(
		projectId,
		storyId,
		organizationId,
	);
	const withInstruction = categories.filter((c) => c.instruction);
	const fill = useMutation({
		mutationFn: () =>
			orpcClient.projects.stories.categories.fillForStory({
				projectId,
				storyId,
				organizationId,
			}),
		onSuccess: ({ results }) => {
			invalidateStory();
			onChanged();
			const assigned = results.filter((r) => r.values.length > 0);
			const kept = results.filter((r) => r.skipped).length;
			if (assigned.length === 0 && kept === 0) {
				toast.info("No value clearly fits this work item");
				return;
			}
			const parts = assigned.map((r) => {
				const name =
					categories.find((c) => c.key === r.categoryKey)?.name ??
					r.categoryKey;
				return `${name}: ${r.values.join(", ")}`;
			});
			if (kept > 0) {
				parts.push(
					`${kept} set by a person ${kept === 1 ? "was" : "were"} kept`,
				);
			}
			toast.success("Filled with AI", { description: parts.join("; ") });
		},
		onError: (error) =>
			toast.error("Could not fill with AI", {
				description: error.message,
			}),
	});
	const disabledReason =
		withInstruction.length === 0
			? "Add an instruction to a category in Project settings → Project Management first"
			: undefined;
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			className="h-7 px-2 text-xs"
			onClick={() => fill.mutate()}
			disabled={Boolean(disabledReason) || fill.isPending}
			title={
				disabledReason ??
				`Fill ${withInstruction.map((c) => c.name).join(", ")} from the work item, project context and code`
			}
		>
			{fill.isPending ? (
				<Loader2Icon className="size-3.5 animate-spin" />
			) : (
				<SparklesIcon className="size-3.5" />
			)}
			Fill with AI
		</Button>
	);
}

/** One field per category (Area first) on the work item page. */
export function StoryCategoryFields(props: Props) {
	if (props.categories.length === 0) {
		return null;
	}
	return (
		<div className="space-y-3">
			{props.canEdit && (
				<div className="flex justify-end">
					<FillWithAiButton {...props} />
				</div>
			)}
			{props.categories.map((category) => (
				<CategoryField
					key={category.id}
					category={category}
					{...props}
				/>
			))}
		</div>
	);
}

function CategoryField({
	category,
	projectId,
	storyId,
	organizationId,
	tags,
	canEdit,
	onChanged,
}: Props & { category: StoryCategory }) {
	const invalidateStory = useInvalidateStory(
		projectId,
		storyId,
		organizationId,
	);
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState("");
	const selected = storyValuesForCategory(tags, category);

	const save = useMutation({
		mutationFn: (values: ({ id: string } | { name: string })[]) =>
			orpcClient.projects.stories.categories.setForStory({
				projectId,
				storyId,
				organizationId,
				categoryKey: category.key,
				values,
			}),
		onSuccess: () => {
			setDraft("");
			invalidateStory();
			onChanged();
		},
		onError: (error) =>
			toast.error(`Failed to update ${category.name}`, {
				description: error.message,
			}),
	});

	const ids = selected.map((v) => ({ id: v.id }));
	const toggle = (value: StoryCategoryValue) => {
		const has = selected.some((v) => v.id === value.id);
		save.mutate(
			has
				? ids.filter((v) => v.id !== value.id)
				: [...ids, { id: value.id }],
		);
	};
	const createFromDraft = () => {
		const name = draft.trim();
		if (!name) {
			return;
		}
		const existing = findCategoryValueMatch(category.values, name);
		if (existing) {
			if (!selected.some((v) => v.id === existing.id)) {
				toggle(existing);
			} else {
				setDraft("");
			}
			return;
		}
		save.mutate([...ids, { name }]);
	};

	const filter = draft.trim().toLowerCase();
	const options = category.values.filter(
		(v) => !filter || v.name.toLowerCase().includes(filter),
	);
	const exactMatch = filter
		? findCategoryValueMatch(category.values, draft)
		: null;

	return (
		<div className="space-y-1.5">
			<Label className="flex items-center gap-2">
				<LayersIcon className="size-4" />
				{category.name}
			</Label>
			<div className="flex min-h-[32px] flex-wrap items-center gap-1">
				{selected.map((value) => (
					<Badge key={value.id} variant="outline" className="gap-1">
						{value.name}
						{canEdit && (
							<button
								type="button"
								aria-label={`Remove ${category.name} ${value.name}`}
								onClick={() => toggle(value)}
								className="ml-1 hover:text-destructive"
								disabled={save.isPending}
							>
								<XIcon className="size-3" />
							</button>
						)}
					</Badge>
				))}
				{selected.length === 0 && (
					<span className="text-muted-foreground text-xs">
						No {category.name.toLowerCase()}
					</span>
				)}
				{canEdit && (
					<Popover open={open} onOpenChange={setOpen}>
						<PopoverTrigger asChild>
							<button
								type="button"
								aria-label={`Set ${category.name}`}
								className={cn(
									"inline-flex h-7 items-center gap-1 rounded-md border border-border/60 px-2 text-xs font-medium text-muted-foreground hover:text-foreground",
									"focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
								)}
							>
								<PlusIcon className="size-3.5" />
								{category.name}
							</button>
						</PopoverTrigger>
						<PopoverContent align="start" className="w-64 p-0">
							<Command shouldFilter={false}>
								<CommandInput
									value={draft}
									onValueChange={setDraft}
									placeholder={`Find or add ${category.name.toLowerCase()}…`}
									onKeyDown={(e) => {
										if (
											e.key === "Enter" &&
											draft.trim() &&
											options.length === 0
										) {
											e.preventDefault();
											createFromDraft();
										}
									}}
								/>
								<CommandList>
									<CommandEmpty>
										{draft.trim()
											? `Press Enter to add "${draft.trim()}"`
											: "No values yet"}
									</CommandEmpty>
									<CommandGroup>
										{options.map((value) => {
											const isOn = selected.some(
												(v) => v.id === value.id,
											);
											return (
												<CommandItem
													key={value.id}
													value={value.id}
													onSelect={() =>
														toggle(value)
													}
												>
													<CheckIcon
														className={cn(
															"size-4",
															isOn
																? "opacity-100"
																: "opacity-0",
														)}
													/>
													{value.name}
												</CommandItem>
											);
										})}
										{filter &&
											!exactMatch &&
											options.length > 0 && (
												<CommandItem
													value={`create:${draft}`}
													onSelect={createFromDraft}
												>
													<PlusIcon className="size-4" />
													Add "{draft.trim()}"
												</CommandItem>
											)}
									</CommandGroup>
								</CommandList>
							</Command>
						</PopoverContent>
					</Popover>
				)}
			</div>
		</div>
	);
}

type TagsAndCategoriesProps = {
	projectId: string;
	storyId: string;
	organizationId: string | null;
	tags: { id: string; value: string; createdById: string | null }[];
	currentUserId: string | undefined;
	canAddTags: boolean;
	canManageAllTags: boolean;
	maxVisible?: number;
};

/**
 * The work item's category fields followed by its free tags. Tags that carry
 * a category value render in their category field, not as free tags.
 */
export function StoryTagsAndCategories(props: TagsAndCategoriesProps) {
	const { categories, invalidate } = useStoryCategories(
		props.projectId,
		props.organizationId,
	);
	const categoryKeys = new Set(categories.map((c) => c.key));
	const freeTags = props.tags.filter((t) => {
		const parsed = parseCategoryTag(t.value);
		return !parsed || !categoryKeys.has(parsed.key);
	});
	return (
		<div className="space-y-4">
			<StoryCategoryFields
				projectId={props.projectId}
				storyId={props.storyId}
				organizationId={props.organizationId}
				tags={props.tags}
				categories={categories}
				canEdit={props.canAddTags}
				onChanged={() => void invalidate()}
			/>
			<StoryTagEditor {...props} tags={freeTags} />
		</div>
	);
}
