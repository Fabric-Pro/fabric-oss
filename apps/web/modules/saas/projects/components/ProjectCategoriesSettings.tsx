"use client";

import { PROJECT_SETTINGS_CARD_ANCHORS } from "@repo/config/project-settings";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Card } from "@ui/components/card";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Input } from "@ui/components/input";
import { Switch } from "@ui/components/switch";
import { Textarea } from "@ui/components/textarea";
import {
	Loader2Icon,
	MoreHorizontalIcon,
	PlusIcon,
	SparklesIcon,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import {
	type StoryCategory,
	type StoryCategoryValue,
	useStoryCategories,
} from "../hooks/useStoryCategories";
import {
	CategoryAssistButton,
	CategoryInstructionDialog,
	useCategoryAssist,
} from "./CategoryInstructionDialog";
import { CategoryRefillControl } from "./CategoryRefillControl";

type Props = {
	project: {
		id: string;
		name?: string | null;
		organizationId?: string | null;
	};
	canEdit: boolean;
};

type TextPrompt = {
	title: string;
	label: string;
	initial: string;
	submit: (text: string) => Promise<unknown>;
	/** A longer text: a textarea, and an empty answer is allowed. */
	multiline?: { maxLength: number };
};

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : "Something went wrong";
}

/**
 * Project settings: the work item category catalog. Area is built in; a
 * project can add its own categories. Values resolve by spelling, so adding
 * "payments" next to "Payment" returns the existing value instead of a copy.
 */
export function ProjectCategoriesSettings({ project, canEdit }: Props) {
	const scope = {
		projectId: project.id,
		organizationId: project.organizationId ?? null,
	};
	const { categories, isLoading, invalidate } = useStoryCategories(
		project.id,
		project.organizationId,
	);
	const [prompt, setPrompt] = useState<TextPrompt | null>(null);
	const [newCategory, setNewCategory] = useState("");
	const assist = useCategoryAssist({
		projectId: project.id,
		projectName: project.name,
		categories,
	});

	const createCategory = useMutation({
		mutationFn: (name: string) =>
			orpcClient.projects.stories.categories.create({ ...scope, name }),
		onSuccess: (res) => {
			setNewCategory("");
			toast.success(`Added category "${res.category.name}"`);
			void invalidate();
		},
		onError: (e) => toast.error(errorMessage(e)),
	});

	const onAddCategory = (e: FormEvent) => {
		e.preventDefault();
		const name = newCategory.trim();
		if (name) {
			createCategory.mutate(name);
		}
	};

	return (
		<Card
			id={PROJECT_SETTINGS_CARD_ANCHORS.categories}
			tabIndex={-1}
			className="rounded-lg border p-6"
		>
			<div className="space-y-5">
				<div className="space-y-1">
					<div className="flex items-center justify-between gap-3">
						<p className="font-medium text-foreground">
							Categories
						</p>
						{canEdit && (
							<CategoryAssistButton assist={assist} focus="all" />
						)}
					</div>
					<p className="max-w-3xl text-sm text-muted-foreground">
						Group work items by product area or any other category.
						Spellings such as "payment" and "Payments" resolve to
						one value. Values stay inside Fabric and are not sent to
						your PM tool.
					</p>
				</div>

				<CategoryRefillControl
					projectId={project.id}
					organizationId={project.organizationId ?? null}
					categories={categories}
					canEdit={canEdit}
					onFinished={invalidate}
				/>

				{isLoading ? (
					<div className="flex items-center gap-2 text-sm text-muted-foreground">
						<Loader2Icon className="size-4 animate-spin" />
						Loading categories…
					</div>
				) : (
					categories.map((category) => (
						<CategoryBlock
							key={category.id}
							category={category}
							scope={scope}
							projectName={project.name}
							canEdit={canEdit}
							onChanged={invalidate}
							openPrompt={setPrompt}
						/>
					))
				)}

				{canEdit && (
					<form
						onSubmit={onAddCategory}
						className="flex max-w-md items-center gap-2"
					>
						<Input
							id="project-categories-new-category"
							aria-label="New category name"
							placeholder="New category, e.g. Customer"
							value={newCategory}
							onChange={(e) => setNewCategory(e.target.value)}
							maxLength={40}
						/>
						<Button
							type="submit"
							variant="light"
							size="sm"
							disabled={
								!newCategory.trim() || createCategory.isPending
							}
						>
							<PlusIcon className="size-4" />
							Add category
						</Button>
					</form>
				)}
			</div>

			<TextPromptDialog prompt={prompt} onClose={() => setPrompt(null)} />
		</Card>
	);
}

function CategoryBlock({
	category,
	scope,
	projectName,
	canEdit,
	onChanged,
	openPrompt,
}: {
	category: StoryCategory;
	scope: { projectId: string; organizationId: string | null };
	projectName?: string | null;
	canEdit: boolean;
	onChanged: () => Promise<unknown>;
	openPrompt: (p: TextPrompt) => void;
}) {
	const [newValue, setNewValue] = useState("");
	const [instructionOpen, setInstructionOpen] = useState(false);
	const api = orpcClient.projects.stories.categories;

	const updateSettings = useMutation({
		mutationFn: (patch: { autoFill?: boolean; allowNewValues?: boolean }) =>
			api.updateSettings({
				...scope,
				categoryKey: category.key,
				...patch,
			}),
		onSuccess: () => void onChanged(),
		onError: (e) => toast.error(errorMessage(e)),
	});

	const addValue = useMutation({
		mutationFn: (name: string) =>
			api.addValue({ ...scope, categoryKey: category.key, name }),
		onSuccess: (res, name) => {
			setNewValue("");
			if (res.created) {
				toast.success(`Added "${res.value.name}"`);
			} else {
				toast.info(`"${name}" already exists as "${res.value.name}"`);
			}
			void onChanged();
		},
		onError: (e) => toast.error(errorMessage(e)),
	});

	const act = async (work: Promise<unknown>, done: string) => {
		try {
			await work;
			toast.success(done);
			await onChanged();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	};

	const onAddValue = (e: FormEvent) => {
		e.preventDefault();
		const name = newValue.trim();
		if (name) {
			addValue.mutate(name);
		}
	};

	return (
		<section
			className="space-y-3 border-t pt-4"
			aria-label={`${category.name} category`}
		>
			<div className="flex items-center gap-2">
				<p className="text-sm font-semibold text-foreground">
					{category.name}
				</p>
				{category.isSystem && <Badge variant="info">Built-in</Badge>}
				{canEdit && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={`${category.name} category actions`}
							>
								<MoreHorizontalIcon className="size-4" />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start">
							<DropdownMenuItem
								onSelect={() =>
									openPrompt({
										title: `Rename ${category.name}`,
										label: "Category name",
										initial: category.name,
										submit: (name) =>
											act(
												api.rename({
													...scope,
													categoryKey: category.key,
													name,
												}),
												"Category renamed",
											),
									})
								}
							>
								Rename
							</DropdownMenuItem>
							{!category.isSystem && (
								<DropdownMenuItem
									className="text-destructive"
									onSelect={() =>
										act(
											api.delete({
												...scope,
												categoryKey: category.key,
											}),
											`Deleted ${category.name}`,
										)
									}
								>
									Delete category
								</DropdownMenuItem>
							)}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
				{canEdit ? (
					<div className="ml-auto flex items-center gap-4 text-xs text-muted-foreground">
						<label
							htmlFor={`category-autofill-${category.key}`}
							className="flex items-center gap-2"
						>
							<Switch
								id={`category-autofill-${category.key}`}
								checked={category.autoFill ?? false}
								disabled={
									!category.instruction ||
									updateSettings.isPending
								}
								onCheckedChange={(autoFill) =>
									updateSettings.mutate({ autoFill })
								}
								aria-label={`Auto-fill ${category.name} with AI`}
							/>
							Auto-fill with AI
						</label>
						<label
							htmlFor={`category-new-values-${category.key}`}
							className="flex items-center gap-2"
						>
							<Switch
								id={`category-new-values-${category.key}`}
								checked={category.allowNewValues ?? false}
								disabled={updateSettings.isPending}
								onCheckedChange={(allowNewValues) =>
									updateSettings.mutate({ allowNewValues })
								}
								aria-label={`Let AI add new ${category.name} values`}
							/>
							AI may add values
						</label>
					</div>
				) : (
					category.autoFill && (
						<Badge variant="info" className="ml-auto">
							Auto-fill on
						</Badge>
					)
				)}
			</div>

			<div className="flex items-start gap-3 text-sm">
				<p
					className={
						category.instruction
							? "min-w-0 flex-1 whitespace-pre-line text-muted-foreground"
							: "min-w-0 flex-1 text-muted-foreground"
					}
				>
					{category.instruction ??
						`No instruction yet. Add one so Fabric can fill ${category.name} with AI.`}
				</p>
				{canEdit && (
					<Button
						type="button"
						variant="light"
						size="sm"
						className="shrink-0"
						onClick={() => setInstructionOpen(true)}
					>
						<SparklesIcon className="size-4" />
						{category.instruction
							? "Edit instruction"
							: "Add instruction"}
					</Button>
				)}
			</div>
			{canEdit && (
				<CategoryInstructionDialog
					category={category}
					scope={scope}
					projectName={projectName}
					open={instructionOpen}
					onOpenChange={setInstructionOpen}
					onSaved={onChanged}
				/>
			)}

			{category.values.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					No values yet. Add one below, or let Fabric add them as it
					analyses work items.
				</p>
			) : (
				<ul className="divide-y rounded-md border">
					{category.values.map((value) => (
						<ValueRow
							key={value.id}
							value={value}
							siblings={category.values}
							canEdit={canEdit}
							onRename={() =>
								openPrompt({
									title: `Rename "${value.name}"`,
									label: "Value name",
									initial: value.name,
									submit: (name) =>
										act(
											api.renameValue({
												...scope,
												valueId: value.id,
												name,
											}),
											"Value renamed",
										),
								})
							}
							onDescribe={() =>
								openPrompt({
									title: `What belongs to "${value.name}"?`,
									label: "Description",
									initial: value.description ?? "",
									multiline: { maxLength: 500 },
									submit: (description) =>
										act(
											api.setValueDescription({
												...scope,
												valueId: value.id,
												description:
													description || null,
											}),
											"Description saved",
										),
								})
							}
							onAlias={() =>
								openPrompt({
									title: `Another spelling for "${value.name}"`,
									label: "Spelling",
									initial: "",
									submit: (alias) =>
										act(
											api.addAlias({
												...scope,
												valueId: value.id,
												alias,
											}),
											"Spelling added",
										),
								})
							}
							onMerge={(target) =>
								act(
									api.mergeValues({
										...scope,
										valueId: value.id,
										targetId: target.id,
									}),
									`Merged "${value.name}" into "${target.name}"`,
								)
							}
							onDelete={() =>
								act(
									api.deleteValue({
										...scope,
										valueId: value.id,
									}),
									`Deleted "${value.name}"`,
								)
							}
						/>
					))}
				</ul>
			)}

			{canEdit && (
				<form
					onSubmit={onAddValue}
					className="flex max-w-md items-center gap-2"
				>
					<Input
						id={`project-categories-new-value-${category.key}`}
						aria-label={`New ${category.name} value`}
						placeholder={`Add ${category.name.toLowerCase()}, e.g. Payments`}
						value={newValue}
						onChange={(e) => setNewValue(e.target.value)}
						maxLength={60}
					/>
					<Button
						type="submit"
						variant="light"
						size="sm"
						disabled={!newValue.trim() || addValue.isPending}
					>
						<PlusIcon className="size-4" />
						Add
					</Button>
				</form>
			)}
		</section>
	);
}

function ValueRow({
	value,
	siblings,
	canEdit,
	onRename,
	onDescribe,
	onAlias,
	onMerge,
	onDelete,
}: {
	value: StoryCategoryValue;
	siblings: StoryCategoryValue[];
	canEdit: boolean;
	onRename: () => void;
	onDescribe: () => void;
	onAlias: () => void;
	onMerge: (target: StoryCategoryValue) => void;
	onDelete: () => void;
}) {
	const targets = siblings.filter((s) => s.id !== value.id);
	return (
		<li className="flex items-center gap-3 px-3 py-2 text-sm">
			<div className="min-w-0 flex-1">
				<span className="font-medium text-foreground">
					{value.name}
				</span>
				{value.aliases.length > 0 && (
					<span className="ml-2 text-xs text-muted-foreground">
						also: {value.aliases.join(", ")}
					</span>
				)}
				{value.description && (
					<span className="ml-2 text-muted-foreground">
						— {value.description}
					</span>
				)}
			</div>
			<span className="shrink-0 tabular-nums text-xs text-muted-foreground">
				{value.usageCount} {value.usageCount === 1 ? "item" : "items"}
				{value.aiUsageCount ? ` (${value.aiUsageCount} by AI)` : ""}
			</span>
			{canEdit && (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={`Actions for ${value.name}`}
						>
							<MoreHorizontalIcon className="size-4" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuItem onSelect={onRename}>
							Rename
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={onDescribe}>
							{value.description
								? "Edit description"
								: "Add description"}
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={onAlias}>
							Add spelling
						</DropdownMenuItem>
						{targets.length > 0 && (
							<DropdownMenuSub>
								<DropdownMenuSubTrigger>
									Merge into
								</DropdownMenuSubTrigger>
								<DropdownMenuSubContent className="max-h-72 overflow-y-auto">
									{targets.map((t) => (
										<DropdownMenuItem
											key={t.id}
											onSelect={() => onMerge(t)}
										>
											{t.name}
										</DropdownMenuItem>
									))}
								</DropdownMenuSubContent>
							</DropdownMenuSub>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem
							className="text-destructive"
							onSelect={onDelete}
						>
							Delete
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</li>
	);
}

function TextPromptDialog({
	prompt,
	onClose,
}: {
	prompt: TextPrompt | null;
	onClose: () => void;
}) {
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [lastPrompt, setLastPrompt] = useState<TextPrompt | null>(null);
	if (prompt !== lastPrompt) {
		setLastPrompt(prompt);
		setText(prompt?.initial ?? "");
	}

	const onSubmit = async (e: FormEvent) => {
		e.preventDefault();
		if (!prompt || (!prompt.multiline && !text.trim())) {
			return;
		}
		setBusy(true);
		await prompt.submit(text.trim());
		setBusy(false);
		onClose();
	};

	return (
		<Dialog
			open={prompt !== null}
			onOpenChange={(open) => !open && onClose()}
		>
			<DialogContent>
				<form onSubmit={onSubmit} className="space-y-4">
					<DialogHeader>
						<DialogTitle>{prompt?.title}</DialogTitle>
					</DialogHeader>
					{prompt?.multiline ? (
						<Textarea
							id="project-categories-prompt-input"
							aria-label={prompt.label}
							value={text}
							onChange={(e) => setText(e.target.value)}
							maxLength={prompt.multiline.maxLength}
							rows={3}
							autoFocus
						/>
					) : (
						<Input
							id="project-categories-prompt-input"
							aria-label={prompt?.label}
							value={text}
							onChange={(e) => setText(e.target.value)}
							maxLength={60}
							autoFocus
						/>
					)}
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={onClose}>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={
								(!prompt?.multiline && !text.trim()) || busy
							}
						>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
