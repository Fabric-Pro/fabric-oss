"use client";

/**
 * Project setting: from which AI-assessed need an item is pre-investigated
 * automatically.
 *
 * Sits beside the routing card because it governs the same proposals: every
 * item a meeting or monitored chat proposes gets a 0-100 score for how much a
 * lookup in the project's sources would settle before anyone works on it.
 * Items at or above this value are investigated automatically; below it the
 * item shows its score and a Pre-investigate button. The switch turns the
 * automatic run off without losing the score; items are still scored.
 */

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Card } from "@ui/components/card";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { Switch } from "@ui/components/switch";
import { InfoIcon, SearchCheckIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

const DEFAULT_THRESHOLD = 80;

type Change = {
	preInvestigateThreshold?: number;
	preInvestigateAuto?: boolean;
};

type Props = {
	projectId: string;
	organizationId: string | null;
	project: {
		preInvestigateThreshold?: number | null;
		preInvestigateAuto?: boolean | null;
	};
	canEdit: boolean;
};

export function PreInvestigateSettings({
	projectId,
	organizationId,
	project,
	canEdit,
}: Props) {
	// 101 is an older way to say "off"; it reads as off with the default score.
	const storedThreshold =
		project.preInvestigateThreshold ?? DEFAULT_THRESHOLD;
	const storedAuto =
		project.preInvestigateAuto !== false && storedThreshold <= 100;
	const storedScore =
		storedThreshold <= 100 ? storedThreshold : DEFAULT_THRESHOLD;
	const [threshold, setThreshold] = useState(storedScore);
	const [automatic, setAutomatic] = useState(storedAuto);
	const [draft, setDraft] = useState(String(storedScore));

	// Keep in step with a refetched project (another tab, another member).
	useEffect(() => {
		setThreshold(storedScore);
		setDraft(String(storedScore));
	}, [storedScore]);
	useEffect(() => {
		setAutomatic(storedAuto);
	}, [storedAuto]);

	const mutation = useMutation({
		mutationFn: async (change: Change) =>
			await orpcClient.projects.update({
				id: projectId,
				organizationId,
				...change,
			}),
		onSuccess: (_result, change) => {
			const score = change.preInvestigateThreshold ?? threshold;
			setThreshold(score);
			if (change.preInvestigateAuto !== undefined) {
				setAutomatic(change.preInvestigateAuto);
			}
			toast.success(
				change.preInvestigateAuto === false
					? "Items will be pre-investigated only on request"
					: `Items scoring ${score}% or more will be pre-investigated automatically`,
			);
		},
		onError: () => {
			toast.error("Could not change the pre-investigation setting");
		},
	});

	const save = () => {
		const value = Number.parseInt(draft, 10);
		if (!Number.isInteger(value) || value < 0 || value > 100) {
			toast.error("Enter a whole number from 0 to 100");
			setDraft(String(threshold));
			return;
		}
		if (value !== threshold) {
			mutation.mutate({ preInvestigateThreshold: value });
		}
	};

	return (
		<Card className="rounded-lg p-5">
			<div className="flex items-start justify-between gap-3">
				<div className="flex items-start gap-3">
					<SearchCheckIcon
						aria-hidden="true"
						className="mt-0.5 size-4 shrink-0 text-muted-foreground"
					/>
					<div>
						<Label
							htmlFor="pre-investigate-toggle"
							className="font-semibold text-sm"
						>
							Pre-investigate proposed items automatically
						</Label>
						<p className="mt-1 max-w-prose text-muted-foreground text-xs">
							Fabric scores every proposed item for how much a
							look into this project's code, Living Memory,
							decisions and backlog would settle before anyone
							works on it, such as finding where something lives
							or what a prompt says. Items at or above the score
							below are investigated automatically; the others
							show their score and a Pre-investigate button.
							Turned off, items are still scored and run only when
							someone asks.
						</p>
					</div>
				</div>
				<Switch
					id="pre-investigate-toggle"
					checked={automatic}
					onCheckedChange={(next) =>
						mutation.mutate(
							next && storedThreshold > 100
								? {
										preInvestigateAuto: true,
										preInvestigateThreshold: threshold,
									}
								: { preInvestigateAuto: next },
						)
					}
					disabled={!canEdit || mutation.isPending}
					aria-label="Pre-investigate proposed items automatically"
				/>
			</div>
			{automatic && (
				<div className="mt-3 flex items-center gap-2 text-xs">
					<Label
						htmlFor="pre-investigate-threshold"
						className="text-xs"
					>
						From a score of
					</Label>
					<Input
						id="pre-investigate-threshold"
						type="number"
						inputMode="numeric"
						min={0}
						max={100}
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
						onBlur={save}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								save();
							}
						}}
						disabled={!canEdit || mutation.isPending}
						className="h-7 w-16 text-xs"
					/>
					<span className="text-muted-foreground">%</span>
				</div>
			)}
			<p className="mt-3 flex items-center gap-1.5 text-muted-foreground text-xs">
				<InfoIcon aria-hidden="true" className="size-3.5 shrink-0" />
				Each automatic run uses AI credits; a higher score runs fewer of
				them
			</p>
		</Card>
	);
}
