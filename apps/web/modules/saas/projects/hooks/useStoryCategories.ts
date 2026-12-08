"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

export type StoryCategoryValue = {
	id: string;
	slug: string;
	name: string;
	aliases: string[];
	description?: string | null;
	usageCount: number;
	/** Items whose value the AI classifier set. */
	aiUsageCount?: number;
};

export type StoryCategory = {
	id: string;
	key: string;
	name: string;
	isSystem: boolean;
	instruction?: string | null;
	autoFill?: boolean;
	allowNewValues?: boolean;
	values: StoryCategoryValue[];
};

/** The project's category catalog (Area plus custom categories). */
export function useStoryCategories(
	projectId: string,
	organizationId: string | null | undefined,
	options: { enabled?: boolean } = {},
) {
	const input = { projectId, organizationId: organizationId ?? null };
	const query = useQuery({
		...orpc.projects.stories.categories.list.queryOptions({ input }),
		enabled: options.enabled ?? true,
		staleTime: 60_000,
	});
	const queryClient = useQueryClient();
	const invalidate = useCallback(
		() =>
			queryClient.invalidateQueries({
				queryKey: orpc.projects.stories.categories.list.queryKey({
					input: {
						projectId,
						organizationId: organizationId ?? null,
					},
				}),
			}),
		[queryClient, projectId, organizationId],
	);
	return {
		categories: (query.data?.categories ?? []) as StoryCategory[],
		isLoading: query.isLoading,
		error: query.error,
		invalidate,
	};
}
