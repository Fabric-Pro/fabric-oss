"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { Textarea } from "@ui/components/textarea";
import { PencilIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import Markdown from "react-markdown";
import { toast } from "sonner";
import { isCodingRunActive } from "../../lib/coding-run-visibility";
import { getTurndownService } from "../../lib/editor-markdown-save";
import type { UserStory } from "../../lib/stories/types";
import {
	formatStoredStoryContent,
	hasAcceptanceCriteriaHeading,
	parseStoryContent,
} from "../../lib/story-content";
import { invalidateStoryReadiness } from "./useStoryReadiness";

type Story = Pick<
	UserStory,
	"id" | "title" | "version" | "description" | "acceptanceCriteria"
>;
type Props = {
	story: Story;
	projectId: string;
	organizationId: string;
	canEdit: boolean;
	children: ReactNode;
};

// Media returned by stories.get may contain temporary URLs. Keep rich content
// in the full editor, which knows how to preserve the original attachment keys.
function rich(value?: string | null) {
	return (
		!!value &&
		/<\/?[a-z][\w-]*(?:\s[^>]*)?\/?\s*>|story-media\/|!\[.*?\]\(/i.test(
			value,
		)
	);
}

// Legacy stories may hold the same criteria in both columns. Use the
// same boundary as the assisted editor, without rewriting unrelated fields.
function parts(story: Story) {
	const description = story.description ?? "";
	const acceptanceCriteria = story.acceptanceCriteria ?? "";
	if (
		!rich(description) &&
		!rich(acceptanceCriteria) &&
		(hasAcceptanceCriteriaHeading(description) ||
			hasAcceptanceCriteriaHeading(acceptanceCriteria))
	) {
		return parseStoryContent(
			formatStoredStoryContent({ description, acceptanceCriteria }),
		);
	}
	return { description, acceptanceCriteria };
}

function RequirementText({ value }: { value: string }) {
	const text = value.trimStart().startsWith("<")
		? getTurndownService().turndown(value)
		: value;
	return (
		<div className="prose prose-sm max-w-none break-words dark:prose-invert prose-p:my-2 prose-li:my-1 prose-headings:text-base">
			<Markdown
				skipHtml
				components={{ img: ({ alt }) => <span>{alt}</span> }}
			>
				{text}
			</Markdown>
		</div>
	);
}

export function StoryRequirements({
	story,
	projectId,
	organizationId,
	canEdit,
	children,
}: Props) {
	const t = useTranslations("manualRequirements");
	const body = parts(story);
	const [editing, setEditing] = useState(false);
	return (
		<div className="h-full overflow-y-auto">
			<article className="mx-auto max-w-3xl px-4 py-5 sm:px-8 sm:py-7">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="text-base font-semibold">
						{t("requirements")}
					</h2>
					{canEdit && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => setEditing(true)}
						>
							<PencilIcon
								className="mr-1.5 size-3.5"
								aria-hidden
							/>
							{t("edit")}
						</Button>
					)}
				</div>
				{body.description?.trim() ? (
					<RequirementText value={body.description} />
				) : (
					<p className="mt-2 text-sm text-muted-foreground">
						{t("noDescription")}
					</p>
				)}
				<h2 className="mt-6 border-t border-border pt-5 text-base font-semibold">
					{t("criteria")}
				</h2>
				{body.acceptanceCriteria?.trim() ? (
					<RequirementText value={body.acceptanceCriteria} />
				) : (
					<p className="mt-2 text-sm text-muted-foreground">
						{t("noCriteria")}
					</p>
				)}
				{children}
			</article>
			{editing && (
				<RequirementsDialog
					canEdit={canEdit}
					story={story}
					projectId={projectId}
					organizationId={organizationId}
					close={() => setEditing(false)}
				/>
			)}
		</div>
	);
}

function RequirementsDialog({
	canEdit,
	story,
	projectId,
	organizationId,
	close,
}: Pick<Props, "story" | "projectId" | "organizationId" | "canEdit"> & {
	close: () => void;
}) {
	const t = useTranslations("manualRequirements");
	const client = useQueryClient();
	const [base] = useState(story);
	const [initial] = useState(() => parts(story));
	const [title, setTitle] = useState(base.title);
	const [description, setDescription] = useState(initial.description);
	const [criteria, setCriteria] = useState(initial.acceptanceCriteria);
	const [stale, setConflict] = useState(false);
	const conflict =
		stale ||
		!canEdit ||
		story.version !== base.version ||
		story.title !== base.title;
	const editingEmbedded =
		!rich(base.description) &&
		!rich(base.acceptanceCriteria) &&
		hasAcceptanceCriteriaHeading(base.description ?? "") &&
		(description !== initial.description ||
			criteria !== initial.acceptanceCriteria);
	const dirty =
		title !== base.title ||
		description !== initial.description ||
		criteria !== initial.acceptanceCriteria;
	const input = { projectId, organizationId, storyId: base.id };
	const save = useMutation({
		mutationFn: async () => {
			// Never replay a stale form after an intervening edit or permission change.
			const fresh = await orpcClient.projects.stories.get(input);
			if (
				!fresh.canEdit ||
				fresh.story.id !== base.id ||
				isCodingRunActive(fresh.story.codingRuns?.[0]) ||
				fresh.story.tasks?.some((task) =>
					isCodingRunActive(task.codingRuns?.[0]),
				) ||
				fresh.story.version !== base.version ||
				fresh.story.title !== base.title
			) {
				setConflict(true);
				return false;
			}
			await orpcClient.projects.stories.update({
				...input,
				...(title !== base.title ? { title: title.trim() } : {}),
				...(editingEmbedded || description !== initial.description
					? { description: description || null }
					: {}),
				...(editingEmbedded || criteria !== initial.acceptanceCriteria
					? { acceptanceCriteria: criteria || null }
					: {}),
			});
			return true;
		},
		onSuccess: async (saved) => {
			await Promise.all([
				client.invalidateQueries({
					queryKey: orpc.projects.stories.get.queryKey({ input }),
				}),
				client.invalidateQueries({
					queryKey: orpc.projects.stories.board.key({
						input: { projectId },
					}),
				}),
				client.invalidateQueries({
					queryKey:
						orpc.projects.stories.maturation.getEditorState.queryKey(
							{ input },
						),
				}),
				invalidateStoryReadiness(client, input),
			]);
			if (saved) {
				toast.success(t("saved"));
				close();
			}
		},
		retry: false,
	});
	useEffect(() => {
		if (!dirty) {
			return;
		}
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [dirty]);
	const cancel = () => {
		if (!save.isPending && (!dirty || window.confirm(t("discard")))) {
			close();
		}
	};
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					cancel();
				}
			}}
		>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{t("edit")}</DialogTitle>
					<DialogDescription>{t("help")}</DialogDescription>
				</DialogHeader>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (
							dirty &&
							title.trim() &&
							!conflict &&
							!save.isPending
						) {
							save.mutate();
						}
					}}
				>
					<label
						htmlFor="requirements-title"
						className="block space-y-1 text-sm font-medium"
					>
						<span>{t("title")}</span>
						<Input
							id="requirements-title"
							required
							maxLength={500}
							value={title}
							disabled={save.isPending}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</label>
					{(["description", "acceptanceCriteria"] as const).map(
						(field) => (
							<div
								key={field}
								className="block space-y-1 text-sm font-medium"
							>
								<label htmlFor={field}>
									{field === "description"
										? t("requirements")
										: t("criteria")}
								</label>
								{rich(base[field]) ? (
									<Textarea
										id={field}
										readOnly
										className="text-xs text-muted-foreground"
										value={t("rich")}
									/>
								) : (
									<Textarea
										id={field}
										rows={5}
										className="text-sm font-normal leading-6"
										disabled={save.isPending}
										value={
											field === "description"
												? description
												: criteria
										}
										onChange={(e) =>
											(field === "description"
												? setDescription
												: setCriteria)(e.target.value)
										}
									/>
								)}
							</div>
						),
					)}
					{(save.isError || conflict) && (
						<p role="alert" className="text-sm text-destructive">
							{conflict ? t("conflict") : t("failed")}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							disabled={save.isPending}
							onClick={cancel}
						>
							{t("cancel")}
						</Button>
						<Button
							type="submit"
							disabled={
								!dirty ||
								!title.trim() ||
								save.isPending ||
								conflict
							}
						>
							{save.isPending ? t("saving") : t("save")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
