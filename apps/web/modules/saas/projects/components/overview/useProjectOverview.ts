"use client";

/**
 * The stateful Project Overview read (Fizzy #2188), and the one place that
 * says what goes stale after an Overview write.
 *
 * `projects.overview.get` carries every permission the page renders:
 * `canDecide` (refresh, edit items, decide), `refreshMode.canChange` (the
 * mode setting and settings destinations) and `recommendations.access`. The
 * page never derives them from a role.
 *
 * An Overview write also rewrites the legacy `Project` columns that
 * `projects.get` and the readiness checklist read, so `invalidateAfterWrite`
 * refreshes all three.
 */

import type { OverviewView } from "@repo/api/modules/projects/lib/overview/view-schema";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useProjectReadiness } from "../readiness/ProjectReadinessProvider";

export type { OverviewView };
export type OverviewSectionView = OverviewView["sections"]["goals"];
export type OverviewItemView = OverviewSectionView["items"][number];
export type OverviewRecommendedAddition =
	OverviewSectionView["recommendedAdditions"][number];

/** The query key of one project's Overview read. */
export function projectOverviewQueryKey(projectId: string) {
	return orpc.projects.overview.get.queryKey({ input: { projectId } });
}

export function useProjectOverview(projectId: string) {
	return useQuery({
		queryKey: projectOverviewQueryKey(projectId),
		queryFn: () => orpcClient.projects.overview.get({ projectId }),
		staleTime: 10_000,
	});
}

/** Options of one `invalidate` call. */
export type InvalidateOverviewOptions = {
	/**
	 * Whether to reread readiness too (the default). False after a
	 * `useMutation` that succeeded: the readiness provider already rereads
	 * after every mutation success, so asking again only repeats the read.
	 */
	readiness?: boolean;
};

/**
 * Refetch the Overview, `projects.get` and readiness after a write or a
 * finished refresh. `projects.get` is invalidated by its bare key, so the
 * page's own copy refetches along with every other cached input (another
 * tab's `{ id }` read) that holds the columns an Overview write rewrites.
 *
 * The returned function keeps its identity across renders.
 */
export function useInvalidateOverview(projectId: string) {
	const queryClient = useQueryClient();
	// The provider's `refetch` is stable; the context value around it is not.
	const rereadReadiness = useProjectReadiness()?.refetch;
	return useCallback(
		async ({ readiness = true }: InvalidateOverviewOptions = {}) => {
			if (readiness) {
				rereadReadiness?.();
			}
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: projectOverviewQueryKey(projectId),
				}),
				queryClient.invalidateQueries({
					queryKey: orpc.projects.get.key(),
				}),
			]);
		},
		[queryClient, projectId, rereadReadiness],
	);
}
