"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { AlertTriangleIcon, Loader2Icon, SparklesIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { StoryCategory } from "../hooks/useStoryCategories";

const POLL_MS = 3_000;

type Props = {
	projectId: string;
	organizationId: string | null;
	categories: StoryCategory[];
	canEdit: boolean;
	/** Called when a refill finishes, so the value counts refresh. */
	onFinished: () => void;
};

/**
 * "Fill existing items with AI": refills the categories of the project's
 * existing work items in the background, after the categories or their
 * instructions changed. Shows the latest run's progress or result in one
 * line; the Job Hub shows it too.
 */
export function CategoryRefillControl({
	projectId,
	organizationId,
	categories,
	canEdit,
	onFinished,
}: Props) {
	const input = { projectId, organizationId };
	const queryClient = useQueryClient();
	const statusKey = orpc.projects.stories.categories.refillStatus.queryKey({
		input,
	});
	const status = useQuery({
		...orpc.projects.stories.categories.refillStatus.queryOptions({
			input,
		}),
		refetchInterval: (query) =>
			query.state.data?.job?.status === "RUNNING" ? POLL_MS : false,
	});
	const job = status.data?.job ?? null;
	const running = job?.status === "RUNNING";
	const [open, setOpen] = useState(false);
	const [includeClosed, setIncludeClosed] = useState(false);

	// Refresh the value counts once a run this page watched finishes.
	const wasRunning = useRef(false);
	useEffect(() => {
		if (wasRunning.current && !running) {
			onFinished();
		}
		wasRunning.current = running;
	}, [running, onFinished]);

	const instructed = categories.filter((category) => category.instruction);
	const start = useMutation({
		mutationFn: () =>
			orpcClient.projects.stories.categories.refill({
				...input,
				includeClosed,
			}),
		onSuccess: (result) => {
			setOpen(false);
			queryClient.setQueryData(statusKey, { job: result.job });
			toast.success("Filling categories in the background");
		},
		onError: (error) =>
			toast.error(
				error instanceof Error ? error.message : "Could not start",
			),
	});

	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
			{canEdit && (
				<Button
					type="button"
					variant="light"
					size="sm"
					disabled={running || instructed.length === 0}
					title={
						instructed.length === 0
							? "Write an instruction for a category first"
							: undefined
					}
					onClick={() => setOpen(true)}
				>
					<SparklesIcon className="size-4" />
					Fill existing items with AI
				</Button>
			)}
			<RefillStatusLine job={job} />
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Fill existing items with AI</DialogTitle>
						<DialogDescription>
							The AI chooses{" "}
							{instructed
								.map((category) => category.name)
								.join(", ")}{" "}
							again for the project's work items, by each
							category's instruction. It replaces values it set
							before and keeps every value a person set. It runs
							in the background.
						</DialogDescription>
					</DialogHeader>
					<label
						htmlFor="category-refill-include-closed"
						className="flex items-center gap-2 text-sm"
					>
						<Checkbox
							id="category-refill-include-closed"
							checked={includeClosed}
							onCheckedChange={(value) =>
								setIncludeClosed(value === true)
							}
						/>
						Also closed and declined items
					</label>
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => setOpen(false)}
						>
							Cancel
						</Button>
						<Button
							type="button"
							onClick={() => start.mutate()}
							loading={start.isPending}
						>
							Start
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}

function plural(count: number, one: string, many: string) {
	return `${count} ${count === 1 ? one : many}`;
}

type RefillJob = {
	status: "RUNNING" | "COMPLETED" | "FAILED";
	itemsTotal: number | null;
	itemsProcessed: number;
	valuesAssigned: number;
	error: string | null;
	completedAt: Date | string | null;
};

function RefillStatusLine({ job }: { job: RefillJob | null }) {
	if (!job) {
		return null;
	}
	if (job.status === "RUNNING") {
		return (
			<span
				role="status"
				className="flex items-center gap-1.5 text-sm text-muted-foreground"
			>
				<Loader2Icon className="size-3.5 motion-safe:animate-spin" />
				Filling… {job.itemsProcessed}
				{job.itemsTotal !== null ? ` of ${job.itemsTotal}` : ""} items
			</span>
		);
	}
	if (job.status === "FAILED") {
		return (
			<span className="flex items-center gap-1.5 text-sm text-muted-foreground">
				<AlertTriangleIcon className="size-3.5 text-amber-700 dark:text-amber-400" />
				{job.error ?? "The last refill stopped."}
			</span>
		);
	}
	const finished = job.completedAt
		? new Date(job.completedAt).toLocaleString()
		: "";
	return (
		<span className="text-sm text-muted-foreground">
			Last refill: {plural(job.itemsProcessed, "item", "items")},{" "}
			{plural(job.valuesAssigned, "value", "values")} set
			{finished ? ` · ${finished}` : ""}
		</span>
	);
}
