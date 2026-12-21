"use client";

import { ORPCError } from "@orpc/client";
import type { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import {
	useInfiniteQuery,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@ui/components/alert-dialog";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { BookmarkIcon, StarIcon, Trash2Icon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { weekRangeLabel } from "../lib/date-labels";
import type { QueryFilters } from "../lib/query-view";
import type { ReportScope } from "../lib/report-filters";

type Saved = Awaited<
	ReturnType<typeof orpcClient.timeTracking.queries.list>
>["queries"][number];
type Props = {
	context: Extract<ReportScope, { kind: "project" }>;
	filters: QueryFilters;
	onRun: (query: Saved) => void;
};

export function SavedTimeQueries(props: Props) {
	const t = useTranslations("timeTracking.queries");
	const [open, setOpen] = useState(false);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button type="button" size="sm" variant="outline">
					<BookmarkIcon aria-hidden="true" />
					{t("title")}
				</Button>
			</DialogTrigger>
			<DialogContent className="max-h-[85dvh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{t("title")}</DialogTitle>
					<DialogDescription>{t("hint")}</DialogDescription>
				</DialogHeader>
				{open && (
					<QueryLibrary
						{...props}
						onRun={(q) => {
							props.onRun(q);
							setOpen(false);
						}}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function QueryLibrary({
	context: { organizationId, projectId, actorId },
	filters,
	onRun,
}: Props) {
	const t = useTranslations("timeTracking.queries");
	const id = useId();
	const locale = useLocale();
	const reportText = useTranslations("timeTracking.report");
	const [name, setName] = useState("");
	const [shared, setShared] = useState(false);
	const [group, setGroup] = useState<"mine" | "project" | "favorites">(
		"mine",
	);
	const activeGroup = useRef<HTMLButtonElement>(null);
	const deleting = useRef(false);
	const client = useQueryClient();
	const api = orpc.timeTracking.queries;
	const list = useInfiniteQuery({
		queryKey: [
			...api.list.queryKey({ input: { organizationId, projectId } }),
			{ viewer: actorId },
		],
		gcTime: 0,
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam: cursor }) =>
			api.list.call({ organizationId, projectId, cursor }),
		getNextPageParam: (last) => last.nextCursor ?? undefined,
		staleTime: 0,
	});
	const canShare =
		filters.scope === "project" &&
		!filters.userIds?.length &&
		!filters.storyIds?.length;
	type Action =
		| { type: "save" }
		| { type: "favorite"; query: Saved }
		| { type: "delete"; query: Saved };
	const write = useMutation({
		mutationFn: async (action: Action) => {
			if (action.type === "save") {
				return api.save.call({
					organizationId,
					...(filters.scope === "project" ? { projectId } : {}),
					name: name.trim(),
					filters,
					visibility: shared && canShare ? "project" : "private",
				});
			}
			if (action.type === "favorite") {
				return api.favorite.call({
					organizationId,
					id: action.query.id,
					favorite: !action.query.isFavorite,
				});
			}
			return api.remove.call({ organizationId, id: action.query.id });
		},
		onSuccess: async (_result, action) => {
			if (action.type === "save") {
				setName("");
				setGroup(shared && canShare ? "project" : "mine");
				setShared(false);
			}
			await client.invalidateQueries({ queryKey: api.list.key() });
		},
	});
	const nameConflict =
		write.variables?.type === "save" &&
		write.error instanceof ORPCError &&
		write.error.code === "CONFLICT";
	const visible = list.data?.pages
		.flatMap((page) => page.queries)
		.filter((q) =>
			group === "favorites"
				? q.isFavorite
				: group === "mine"
					? q.isMine
					: q.visibility === "project",
		);
	return (
		<div className="space-y-4">
			<div className="flex flex-wrap gap-1">
				{(["mine", "project", "favorites"] as const).map((tab) => (
					<Button
						key={tab}
						variant={tab === group ? "secondary" : "ghost"}
						size="sm"
						aria-pressed={tab === group}
						ref={tab === group ? activeGroup : undefined}
						onClick={() => setGroup(tab)}
					>
						{t(tab)}
					</Button>
				))}
			</div>
			{list.isError ? (
				<p role="alert">{t("loadFailed")}</p>
			) : list.isPending ||
				(list.isFetching && !list.isFetchingNextPage) ? (
				<output>{t("loading")}</output>
			) : !visible?.length ? (
				<p className="text-muted-foreground text-sm">{t("empty")}</p>
			) : (
				<ul className="divide-y divide-border">
					{visible.map((q) => (
						<li
							key={q.id}
							className="flex flex-wrap items-center gap-2 py-2"
						>
							<Button
								size="sm"
								variant="ghost"
								className="h-auto min-w-0 flex-1 flex-col items-start gap-0.5 whitespace-normal text-left"
								aria-describedby={`${id}-${q.id}-scope`}
								aria-label={t("run", { name: q.name })}
								onClick={() => onRun(q)}
							>
								<span className="max-w-full truncate">
									{q.name}
								</span>
								<span
									id={`${id}-${q.id}-scope`}
									className="font-normal text-muted-foreground text-xs"
								>
									{reportText(
										q.filters.scope === "all-accessible"
											? "allAccessible"
											: q.filters.scope === "mine"
												? "myEntries"
												: "thisProject",
									)}
									{" · "}
									{weekRangeLabel(
										q.filters.from,
										q.filters.to,
										locale,
									)}
								</span>
							</Button>
							<Button
								size="icon-sm"
								variant="ghost"
								aria-label={t("favorite", { name: q.name })}
								aria-pressed={q.isFavorite}
								disabled={write.isPending}
								onClick={() =>
									write.mutate({ type: "favorite", query: q })
								}
							>
								<StarIcon
									className={
										q.isFavorite ? "fill-current" : ""
									}
									aria-hidden="true"
								/>
							</Button>
							{q.isMine && (
								<AlertDialog>
									<AlertDialogTrigger asChild>
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											disabled={write.isPending}
											aria-label={t("delete", {
												name: q.name,
											})}
										>
											<Trash2Icon aria-hidden="true" />
										</Button>
									</AlertDialogTrigger>
									<AlertDialogContent
										onCloseAutoFocus={(event) => {
											if (
												deleting.current &&
												activeGroup.current
											) {
												event.preventDefault();
												activeGroup.current.focus();
											}
											deleting.current = false;
										}}
									>
										<AlertDialogHeader>
											<AlertDialogTitle className="break-words">
												{t("delete", { name: q.name })}
											</AlertDialogTitle>
											<AlertDialogDescription>
												{t("deleteHint")}
											</AlertDialogDescription>
										</AlertDialogHeader>
										<AlertDialogFooter>
											<AlertDialogCancel>
												{t("cancel")}
											</AlertDialogCancel>
											<AlertDialogAction
												variant="destructive"
												onClick={() => {
													deleting.current = true;
													write.mutate({
														type: "delete",
														query: q,
													});
												}}
											>
												{t("confirmDelete")}
											</AlertDialogAction>
										</AlertDialogFooter>
									</AlertDialogContent>
								</AlertDialog>
							)}
						</li>
					))}
				</ul>
			)}
			{list.hasNextPage && (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={list.isFetchingNextPage}
					onClick={() => list.fetchNextPage()}
				>
					{t("more")}
				</Button>
			)}
			<form
				className="space-y-3 border-border border-t pt-3"
				onSubmit={(e) => {
					e.preventDefault();
					if (name.trim() && !write.isPending) {
						write.mutate({ type: "save" });
					}
				}}
			>
				<Label htmlFor={id}>{t("name")}</Label>
				<Input
					id={id}
					value={name}
					maxLength={80}
					aria-invalid={nameConflict || undefined}
					aria-describedby={nameConflict ? `${id}-error` : undefined}
					onChange={(e) => {
						setName(e.target.value);
						if (nameConflict) {
							write.reset();
						}
					}}
				/>
				{canShare && (
					<label
						className="flex items-center gap-2 text-sm"
						htmlFor={`${id}-check`}
					>
						<Checkbox
							id={`${id}-check`}
							checked={shared}
							onCheckedChange={(v) => setShared(v === true)}
						/>
						{t("share")}
					</label>
				)}
				<Button
					type="submit"
					size="sm"
					disabled={!name.trim() || write.isPending}
				>
					{t("saveAs")}
				</Button>
			</form>
			{write.isError && (
				<p
					id={`${id}-error`}
					role="alert"
					className="text-sm text-destructive"
				>
					{nameConflict ? t("nameConflict") : t("writeFailed")}
				</p>
			)}
		</div>
	);
}
