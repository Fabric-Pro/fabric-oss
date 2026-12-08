"use client";

/**
 * A work item's pre-investigation: the AI's estimate of how much a look into
 * the project's sources would settle before anyone works on it, the
 * Pre-investigate button, and the findings (file and line evidence at a
 * named commit, proposed text, blockers). A run starts from the item's
 * earlier findings and looks only into what is new. Read-only review
 * material: the item's text is never changed.
 */

import {
	assessmentForChange,
	extractProposalInvestigation,
	investigationForChange,
} from "@repo/agent-types";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
	InvestigationNote,
	InvestigationStatusLine,
	PreInvestigateItemBar,
} from "./InvestigationNote";

/** How often a running pre-investigation is re-read. */
const WATCH_INTERVAL_MS = 10_000;
/** Stop watching a run that has been "running" this long (it stalled). */
const WATCH_LIMIT_MS = 30 * 60 * 1000;

export function storyPreInvestigationQueryKey(
	projectId: string,
	storyId: string,
) {
	return ["story-pre-investigation", projectId, storyId] as const;
}

export function StoryPreInvestigation({
	projectId,
	organizationId,
	storyId,
	canEdit,
}: {
	projectId: string;
	organizationId: string | null;
	storyId: string;
	canEdit: boolean;
}) {
	const t = useTranslations("projects.proposalInvestigation");
	const queryClient = useQueryClient();
	const queryKey = storyPreInvestigationQueryKey(projectId, storyId);
	const query = useQuery({
		queryKey,
		queryFn: async () => {
			const result =
				await orpcClient.projects.stories.getPreInvestigation({
					projectId,
					organizationId,
					storyId,
				});
			return extractProposalInvestigation(result.investigation);
		},
		refetchInterval: (q) => {
			const data = q.state.data;
			return data?.status === "running" &&
				Date.now() - new Date(data.checkedAt).getTime() < WATCH_LIMIT_MS
				? WATCH_INTERVAL_MS
				: false;
		},
	});
	const mutation = useMutation({
		mutationFn: () =>
			orpcClient.projects.stories.preInvestigate({
				projectId,
				organizationId,
				storyId,
			}),
		onSettled: () => queryClient.invalidateQueries({ queryKey }),
	});

	const investigation = query.data ?? null;
	const change = investigationForChange(investigation, 0);
	const onRun = canEdit ? () => mutation.mutate() : undefined;
	const running = investigation?.status === "running" || mutation.isPending;

	return (
		<section aria-label={t("label")} className="space-y-1">
			<InvestigationStatusLine
				investigation={investigation}
				rerunning={mutation.isPending}
				rerunError={
					mutation.isError
						? t("rerunFailed", { reason: mutation.error.message })
						: null
				}
			/>
			<PreInvestigateItemBar
				assessment={assessmentForChange(investigation, 0)}
				investigated={change !== null}
				running={running}
				onRun={onRun}
				alwaysShow
			/>
			{investigation && change && (
				<InvestigationNote
					investigation={investigation}
					change={change}
				/>
			)}
		</section>
	);
}
