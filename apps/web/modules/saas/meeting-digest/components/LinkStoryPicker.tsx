"use client";

import { useStoriesByLastEdit } from "@saas/projects/hooks/use-stories-by-last-edit";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { useMemo, useState } from "react";

/**
 * Pick a work item to link an action item to (#1902 FR4/AC7).
 *
 * The card treats this as non-negotiable ("All-or-nothing acceptance is not
 * acceptable") — auto-matching is a suggestion engine, so the user must be able
 * to supply the match it missed, not just delete the ones it got wrong.
 *
 * The backlog is fetched lazily on open (never on digest render) and filtered
 * client-side: a project's active backlog is a few hundred items at most, and
 * the existing `projects.stories.board` already serves exactly this shape for the
 * roadmap, so this needs no new endpoint. It is ranked most recently edited
 * first before the 50-item cap.
 *
 * Work items already linked to this action item are excluded rather than shown
 * disabled — re-picking one would be a no-op upsert, and a list that offers
 * choices that do nothing is worse than a shorter list.
 */
export type PickedWorkItem = {
	id: string;
	identifier: string | null;
	title: string;
};

export function LinkStoryPicker({
	open,
	onOpenChange,
	projectId,
	organizationId,
	actionItemText,
	excludeStoryIds,
	onPick,
	onPickStory,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	projectId: string;
	organizationId: string | null;
	actionItemText: string;
	excludeStoryIds: string[];
} & (
	| { onPick: (storyId: string) => Promise<void>; onPickStory?: never }
	| { onPick?: never; onPickStory: (story: PickedWorkItem) => void }
)) {
	const [search, setSearch] = useState("");
	const [pendingId, setPendingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const storiesQuery = useStoriesByLastEdit({
		projectId,
		organizationId,
		// Only pay for the backlog when the user actually opens the picker.
		enabled: open,
	});

	const excluded = useMemo(() => new Set(excludeStoryIds), [excludeStoryIds]);

	const matches = useMemo(() => {
		const term = search.trim().toLowerCase();
		return storiesQuery.stories
			.filter((s) => !excluded.has(s.id))
			.filter((s) =>
				term.length === 0
					? true
					: `${s.identifier} ${s.title}`.toLowerCase().includes(term),
			)
			.slice(0, 50);
	}, [storiesQuery.stories, search, excluded]);

	const pick = async ({ id: storyId, identifier, title }: PickedWorkItem) => {
		setPendingId(storyId);
		setError(null);
		try {
			if (onPickStory) {
				onPickStory({ id: storyId, identifier, title });
			} else {
				await onPick(storyId);
			}
			setSearch("");
			onOpenChange(false);
		} catch {
			setError("Could not add that link — try again.");
		} finally {
			setPendingId(null);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle>Link a work item</DialogTitle>
				<DialogDescription className="line-clamp-2">
					{actionItemText}
				</DialogDescription>

				<Input
					value={search}
					onChange={(e) => setSearch(e.target.value)}
					placeholder="Search features and bugs…"
					aria-label="Search work items"
				/>

				{error ? (
					<output className="text-xs text-destructive">
						{error}
					</output>
				) : null}

				<div className="max-h-72 min-h-0 overflow-y-auto">
					{storiesQuery.isLoading ? (
						<p className="p-2 text-muted-foreground text-sm">
							Loading work items…
						</p>
					) : storiesQuery.isError ? (
						<p className="p-2 text-destructive text-sm">
							Could not load work items.
						</p>
					) : matches.length === 0 ? (
						<p className="p-2 text-muted-foreground text-sm">
							{search.trim()
								? "No work items match that search."
								: "No work items available to link."}
						</p>
					) : (
						<ul className="space-y-1">
							{matches.map((story) => (
								<li key={story.id}>
									<Button
										type="button"
										variant="ghost"
										className="h-auto w-full justify-start px-2 py-1.5 text-left"
										disabled={pendingId !== null}
										onClick={() => pick(story)}
									>
										<span className="font-mono text-xs">
											{story.identifier ?? "—"}
										</span>
										<span className="min-w-0 truncate">
											{story.title}
										</span>
									</Button>
								</li>
							))}
						</ul>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
