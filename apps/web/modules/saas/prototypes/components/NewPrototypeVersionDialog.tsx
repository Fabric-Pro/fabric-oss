"use client";

import { PAGE_LIST_MAX } from "@repo/utils/page-limits";
import { callFabricTool } from "@saas/mcp/lib/fabric-tool-client";
import { PageCommentListSchema } from "@saas/pages/lib/page-comments";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Label } from "@ui/components/label";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import { Skeleton } from "@ui/components/skeleton";
import { Textarea } from "@ui/components/textarea";
import { formatDistanceToNow } from "date-fns";
import { Loader2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import {
	PrototypeDisclosureCheckbox,
	PrototypeStyleSummary,
} from "./PrototypeStyleSection";

const MAX_NOTE_CHARS = 2000;
/** The most comments one new version is built from; the API refuses more. */
const MAX_PICKED_COMMENTS = 30;
/** Pages of comments read for the picker; a longer thread offers its newest. */
const MAX_COMMENT_PAGES = 10;

type Mode = "edit" | "rebuild";

interface PickableComment {
	id: string;
	text: string;
	at: string;
	author: { name: string };
}

export interface StartedPrototypeVersion {
	runId: string;
	commentCount: number;
}

/**
 * Asks for the next version of a prototype page (Fizzy #2611): the page's
 * comments to build it from (those left since its latest version are picked
 * already, older ones are marked "earlier"), an optional note, and whether to
 * edit the current version or rebuild it from the feature. An edit keeps the
 * page's own style, so it asks for the disclosure only for a page styled from
 * the design document; a rebuild resolves the project's style again and shows
 * it, as the first generation does.
 */
export function NewPrototypeVersionDialog({
	open,
	onOpenChange,
	frameId,
	projectId,
	organizationId,
	pageStyleSource,
	onStarted,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	frameId: string;
	projectId: string;
	organizationId: string;
	pageStyleSource: string | undefined;
	onStarted: (started: StartedPrototypeVersion) => void;
}) {
	const t = useTranslations("projects.stories.prototype");
	const [picked, setPicked] = useState<Set<string> | null>(null);
	const [note, setNote] = useState("");
	const [mode, setMode] = useState<Mode>("edit");
	const [acknowledged, setAcknowledged] = useState(false);

	const commentsQuery = useQuery({
		queryKey: [
			"fabric-tool",
			organizationId,
			"fabric_page_comment_list",
			{ frameId },
			"all",
		],
		queryFn: async ({ signal }) => {
			const comments: PickableComment[] = [];
			let cursor: string | undefined;
			for (let page = 0; page < MAX_COMMENT_PAGES; page++) {
				const result = await callFabricTool(
					"fabric_page_comment_list",
					{
						frameId,
						limit: PAGE_LIST_MAX,
						...(cursor ? { cursor } : {}),
					},
					{ organizationId, signal, schema: PageCommentListSchema },
				);
				comments.push(...result.comments);
				cursor = result.nextCursor ?? undefined;
				if (!cursor) {
					break;
				}
			}
			return comments.reverse();
		},
		enabled: open,
	});

	const latestVersionQuery = useQuery({
		queryKey: ["frame", "history", frameId, organizationId, "latest"],
		queryFn: () =>
			orpcClient.frames.getHistory({
				id: frameId,
				organizationId,
				limit: 1,
			}),
		enabled: open,
	});

	const styleQuery = useQuery({
		...orpc.prototypes.resolveStyle.queryOptions({ input: { projectId } }),
		enabled: open && mode === "rebuild",
	});
	const style = styleQuery.data;

	const iterate = useMutation(
		orpc.prototypes.iterate.mutationOptions({
			onSuccess: ({ runId }, { commentIds }) => {
				toast.success(t("iterate.started"));
				onStarted({ runId, commentCount: commentIds.length });
				close();
			},
			onError: (error) =>
				toast.error(t("iterate.startFailed", { error: error.message })),
		}),
	);

	const comments = commentsQuery.data ?? [];
	const latestVersionAt = latestVersionQuery.data?.history[0]?.editedAt;
	const isEarlier = (comment: PickableComment) =>
		latestVersionAt !== undefined &&
		new Date(comment.at) <= new Date(latestVersionAt);
	const selected =
		picked ??
		new Set(
			comments
				.filter((comment) => !isEarlier(comment))
				.slice(0, MAX_PICKED_COMMENTS)
				.map((comment) => comment.id),
		);
	const atLimit = selected.size >= MAX_PICKED_COMMENTS;

	const toggle = (id: string, checked: boolean) => {
		const next = new Set(selected);
		if (checked) {
			next.add(id);
		} else {
			next.delete(id);
		}
		setPicked(next);
	};

	function close() {
		onOpenChange(false);
		setPicked(null);
		setNote("");
		setMode("edit");
		setAcknowledged(false);
	}

	const loadingComments =
		commentsQuery.isLoading || latestVersionQuery.isLoading;
	const needsAcknowledgement =
		mode === "edit"
			? pageStyleSource === "design-system"
			: (style?.disclosureRequired ?? false);
	const styleReady = mode === "edit" || Boolean(style);
	const canSubmit =
		!loadingComments &&
		(selected.size > 0 || note.trim().length > 0) &&
		styleReady &&
		(!needsAcknowledgement || acknowledged) &&
		!iterate.isPending;

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => (next ? onOpenChange(true) : close())}
		>
			<DialogContent className="max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{t("iterate.dialogTitle")}</DialogTitle>
					<DialogDescription>
						{t("iterate.dialogDescription")}
					</DialogDescription>
				</DialogHeader>

				<div className="space-y-4">
					<fieldset className="space-y-2">
						<legend className="text-sm font-medium">
							{t("iterate.commentsLabel")}
						</legend>
						{loadingComments ? (
							<output
								className="block space-y-2"
								aria-label={t("iterate.commentsLoading")}
							>
								{[0, 1].map((key) => (
									<Skeleton
										key={key}
										className="h-12 rounded-lg"
									/>
								))}
							</output>
						) : commentsQuery.isError ? (
							<p
								role="alert"
								className="text-sm text-destructive"
							>
								{t("iterate.commentsFailed")}
							</p>
						) : comments.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								{t("iterate.noComments")}
							</p>
						) : (
							<ul className="max-h-64 space-y-2 overflow-y-auto">
								{comments.map((comment) => {
									const id = `prototype-comment-${comment.id}`;
									const checked = selected.has(comment.id);
									return (
										<li
											key={comment.id}
											className="flex items-start gap-2 rounded-lg border border-border bg-card p-3"
										>
											<Checkbox
												id={id}
												checked={checked}
												disabled={!checked && atLimit}
												onCheckedChange={(value) =>
													toggle(
														comment.id,
														value === true,
													)
												}
											/>
											<Label
												htmlFor={id}
												className="min-w-0 flex-1 space-y-1 font-normal"
											>
												<span className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
													<span className="font-medium text-foreground">
														{comment.author.name}
													</span>
													<time dateTime={comment.at}>
														{formatDistanceToNow(
															new Date(
																comment.at,
															),
															{ addSuffix: true },
														)}
													</time>
													{isEarlier(comment) ? (
														<span>
															{t(
																"iterate.earlier",
															)}
														</span>
													) : null}
												</span>
												<span className="block whitespace-pre-wrap break-words text-sm text-foreground">
													{comment.text}
												</span>
											</Label>
										</li>
									);
								})}
							</ul>
						)}
						{atLimit ? (
							<p className="text-xs text-muted-foreground">
								{t("iterate.limitReached", {
									max: MAX_PICKED_COMMENTS,
								})}
							</p>
						) : null}
					</fieldset>

					<div className="space-y-2">
						<Label htmlFor="prototype-version-note">
							{t("iterate.noteLabel")}
						</Label>
						<Textarea
							id="prototype-version-note"
							value={note}
							onChange={(event) => setNote(event.target.value)}
							placeholder={t("iterate.notePlaceholder")}
							rows={3}
							maxLength={MAX_NOTE_CHARS}
						/>
					</div>

					<RadioGroup
						aria-label={t("iterate.modeLabel")}
						value={mode}
						onValueChange={(value) => {
							setMode(value as Mode);
							setAcknowledged(false);
						}}
						className="gap-3"
					>
						{(["edit", "rebuild"] as const).map((option) => (
							<div
								key={option}
								className="flex items-start gap-2"
							>
								<RadioGroupItem
									value={option}
									id={`prototype-version-mode-${option}`}
								/>
								<Label
									htmlFor={`prototype-version-mode-${option}`}
									className="space-y-0.5 font-normal"
								>
									<span className="block text-sm">
										{t(`iterate.mode.${option}`)}
									</span>
									<span className="block text-xs text-muted-foreground">
										{t(`iterate.modeHint.${option}`)}
									</span>
								</Label>
							</div>
						))}
					</RadioGroup>

					{mode === "rebuild" &&
					(styleQuery.isError || style?.disclosureRequired) ? (
						<PrototypeStyleSummary
							style={style}
							failed={styleQuery.isError}
						/>
					) : null}

					{needsAcknowledgement ? (
						<PrototypeDisclosureCheckbox
							checked={acknowledged}
							onCheckedChange={setAcknowledged}
						/>
					) : null}
				</div>

				<DialogFooter>
					<Button variant="ghost" onClick={close}>
						{t("cancel")}
					</Button>
					<Button
						variant="primary"
						disabled={!canSubmit}
						onClick={() =>
							iterate.mutate({
								projectId,
								frameId,
								commentIds: [...selected],
								note: note.trim() || undefined,
								mode,
								acknowledgeStyleDisclosure: acknowledged,
							})
						}
					>
						{iterate.isPending && (
							<Loader2Icon className="mr-1 size-4 motion-safe:animate-spin" />
						)}
						{t("iterate.submit")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
