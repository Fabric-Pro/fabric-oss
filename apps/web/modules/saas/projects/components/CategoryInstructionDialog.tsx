"use client";

import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { orpcClient } from "@shared/lib/orpc-client";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Label } from "@ui/components/label";
import { Textarea } from "@ui/components/textarea";
import { Loader2Icon, SparklesIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { StoryCategory } from "../hooks/useStoryCategories";

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : "Something went wrong";
}

type AssistFocus = StoryCategory | "all";

/** The most values of one category the Assist message lists. */
const MAX_LISTED_VALUES = 40;
const MAX_TEXT = 300;

function clip(text: string, max = MAX_TEXT): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** One category's current settings, as the Assist message states them. */
function describeCategorySettings(category: StoryCategory): string {
	const values = category.values.slice(0, MAX_LISTED_VALUES).map((value) => {
		const aliases = value.aliases.length
			? ` (also: ${value.aliases.slice(0, 5).join(", ")})`
			: "";
		const description = value.description?.trim()
			? `: ${clip(value.description)}`
			: ": no description";
		return `- ${value.name}${aliases}, ${value.usageCount} items${description}`;
	});
	const more =
		category.values.length > MAX_LISTED_VALUES
			? [`- and ${category.values.length - MAX_LISTED_VALUES} more`]
			: [];
	return [
		`${category.name} (key: ${category.key}${category.isSystem ? ", built in" : ""})`,
		`Instruction: ${category.instruction?.trim() ? clip(category.instruction, 4000) : "none yet"}`,
		`Auto-fill with AI: ${category.autoFill ? "on" : "off"}; AI may add values: ${category.allowNewValues ? "yes" : "no"}`,
		values.length
			? `Values:\n${[...values, ...more].join("\n")}`
			: "Values: none yet",
	].join("\n");
}

/**
 * The first message of an Assist conversation. It carries what the category
 * settings already hold and asks for a draft from the project's own context,
 * so the agent starts from the project instead of asking what a category is:
 * the orchestrator's up-front clarity check reads this message, not the page
 * context.
 */
export function buildCategoryAssistPrompt({
	focus,
	categories,
	projectName,
	draft,
}: {
	focus: AssistFocus;
	categories: StoryCategory[];
	projectName?: string | null;
	draft?: string;
}): string {
	const project = projectName?.trim()
		? ` of the ${projectName.trim()} project`
		: "";
	const subject =
		focus === "all"
			? `every work item category${project}`
			: `the ${focus.name} work item category${project}`;
	const described = focus === "all" ? categories : [focus];
	const draftText =
		focus !== "all" &&
		draft?.trim() &&
		draft.trim() !== (focus.instruction ?? "").trim()
			? `\n\nMy unsaved draft of the ${focus.name} instruction:\n${draft.trim()}`
			: "";
	return [
		`Draft the AI instruction and value descriptions for ${subject}.`,
		"Work item categories are Fabric's own labels on this project's work items (Area is built in). Fabric's AI reads a category's instruction and its value descriptions to choose values for each work item.",
		"Start from what already exists and do not ask me first: the current settings below, the project's context and connected code, and its work items. Then propose the instruction and a description for each value, and say which values you would add, rename or merge. Ask only about what you cannot find out. When I approve, save it with fabric_update_category.",
		`Current settings:\n\n${described.map(describeCategorySettings).join("\n\n")}${draftText}`,
	].join("\n\n");
}

/**
 * Opens the Fabric Agent to work out category instructions and value
 * descriptions in a conversation: one category, or every category. The agent
 * starts from the current settings and the project's context, proposes a
 * draft, discusses it and saves the agreed version, which the person approves.
 * `null` where the agent panel is not available.
 */
export function useCategoryAssist(project: {
	projectId: string;
	projectName?: string | null;
	categories?: StoryCategory[];
}): ((focus: AssistFocus, draft?: string) => void) | null {
	const launcher = useOptionalFabricAgentLauncher();
	if (!launcher) {
		return null;
	}
	return (focus, draft) => {
		launcher.openLauncher({
			projectId: project.projectId,
			projectName: project.projectName ?? null,
			categoryFocus:
				focus === "all" ? "all" : { key: focus.key, name: focus.name },
			prompt: buildCategoryAssistPrompt({
				focus,
				categories: project.categories ?? [],
				projectName: project.projectName,
				draft,
			}),
		});
	};
}

/** "Assist": open the Fabric Agent on the given categories. */
export function CategoryAssistButton({
	assist,
	focus,
	draft,
	onOpened,
}: {
	assist: ReturnType<typeof useCategoryAssist>;
	focus: AssistFocus;
	draft?: string;
	onOpened?: () => void;
}) {
	if (!assist) {
		return null;
	}
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			onClick={() => {
				assist(focus, draft);
				onOpened?.();
			}}
		>
			<SparklesIcon className="size-4" />
			Assist
		</Button>
	);
}

/**
 * Write a category's instruction: how Fabric's AI chooses the category's
 * values for a work item. "Assist" opens the Fabric Agent to work it out in a
 * conversation, together with the value descriptions.
 */
export function CategoryInstructionDialog({
	category,
	scope,
	projectName,
	open,
	onOpenChange,
	onSaved,
}: {
	category: StoryCategory;
	scope: { projectId: string; organizationId: string | null };
	projectName?: string | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onSaved: () => Promise<unknown>;
}) {
	const api = orpcClient.projects.stories.categories;
	const assist = useCategoryAssist({
		projectId: scope.projectId,
		projectName,
	});
	const [instruction, setInstruction] = useState("");
	const [saving, setSaving] = useState(false);
	const [wasOpen, setWasOpen] = useState(false);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (open) {
			setInstruction(category.instruction ?? "");
		}
	}

	const save = async () => {
		setSaving(true);
		try {
			await api.updateSettings({
				...scope,
				categoryKey: category.key,
				instruction: instruction.trim() || null,
			});
			toast.success(`Saved the ${category.name} instruction`);
			await onSaved();
			onOpenChange(false);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{category.name} instruction</DialogTitle>
					<DialogDescription>
						How Fabric's AI chooses {category.name.toLowerCase()}{" "}
						values for a work item. Values a person sets are never
						replaced.
					</DialogDescription>
				</DialogHeader>

				<div className="space-y-2">
					<Label htmlFor="category-instruction-text">
						Instruction
					</Label>
					<Textarea
						id="category-instruction-text"
						value={instruction}
						onChange={(e) => setInstruction(e.target.value)}
						rows={8}
						maxLength={4000}
						placeholder="E.g. Choose the product area the work item changes. Pick one; two only when it clearly spans both. Leave empty for internal chores."
					/>
					{assist && (
						<p className="text-xs text-muted-foreground">
							Assist opens the Fabric Agent to work out the
							instruction and value descriptions with you, from
							the project's context, code and work items.
						</p>
					)}
				</div>

				<DialogFooter className="sm:justify-between">
					<CategoryAssistButton
						assist={assist}
						focus={category}
						draft={instruction}
						onOpened={() => onOpenChange(false)}
					/>
					<div className="flex gap-2">
						<Button
							type="button"
							variant="ghost"
							onClick={() => onOpenChange(false)}
						>
							Cancel
						</Button>
						<Button type="button" onClick={save} disabled={saving}>
							{saving && (
								<Loader2Icon className="size-4 animate-spin" />
							)}
							Save
						</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
