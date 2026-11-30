"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import {
	type InfiniteData,
	keepPreviousData,
	type QueryClient,
	useInfiniteQuery,
} from "@tanstack/react-query";

/** Shared by every Proposal Inbox list query, so one invalidation covers all. */
const PROPOSAL_INBOX_LIST_KEY = "teams-channel-monitor-pending-proposals";

/**
 * The statuses each inbox group lists. Each group pages on its own, so an
 * old Failed proposal is on the Failed group's first page however many
 * newer Pending proposals there are.
 */
const GROUP_STATUSES = {
	pending: ["PENDING"],
	inFlight: ["APPROVED", "APPLYING"],
	failed: ["FAILED"],
	backlog: ["BACKLOG"],
} as const;

type GroupName = keyof typeof GROUP_STATUSES;

type ProposalInboxPage<Row> = {
	proposals: Row[];
	nextCursor: string | null;
	total: number;
};

export type ProposalInboxGroup<Row> = {
	/** The rows of every page loaded so far, newest first. */
	rows: Row[];
	/** Every proposal of the group on the server, matched or not. */
	total: number;
	hasMore: boolean;
	isLoading: boolean;
	isFetching: boolean;
	isLoadingMore: boolean;
	loadMore: () => void;
};

function useProposalInboxGroup<Row>(params: {
	projectId: string;
	organizationId: string | null;
	group: GroupName;
	query: string;
	enabled: boolean;
}): ProposalInboxGroup<Row> {
	const { projectId, organizationId, group, query } = params;
	const result = useInfiniteQuery({
		queryKey: [
			PROPOSAL_INBOX_LIST_KEY,
			projectId,
			organizationId,
			group,
			query,
		],
		queryFn: async ({ pageParam }) => {
			const page =
				await orpcClient.projects.teamsChannelMonitor.pendingProposals.list(
					{
						projectId,
						organizationId,
						status: [...GROUP_STATUSES[group]],
						cursor: pageParam ?? undefined,
						query: query || undefined,
					},
				);
			// The inbox reads the rows through its own row type, as it did
			// before the list was paged.
			return page as ProposalInboxPage<Row>;
		},
		initialPageParam: null as string | null,
		getNextPageParam: (lastPage) => lastPage.nextCursor,
		enabled: params.enabled,
		// A new search keeps the previous rows on screen until it answers.
		placeholderData: keepPreviousData,
	});
	return {
		rows: result.data?.pages.flatMap((page) => page.proposals) ?? [],
		total: result.data?.pages[0]?.total ?? 0,
		hasMore: result.hasNextPage,
		isLoading: result.isLoading,
		isFetching: result.isFetching,
		isLoadingMore: result.isFetchingNextPage,
		loadMore: () => {
			void result.fetchNextPage();
		},
	};
}

/**
 * The inbox's groups, each read from the server a page at a time. `query`
 * is searched on the server across every proposal of a group. The review
 * groups load in the review view, the Rejected group in the Rejected view.
 */
export function useProposalInboxGroups<Row>(params: {
	projectId: string;
	organizationId: string | null;
	open: boolean;
	rejectedView: boolean;
	query: string;
}) {
	const { projectId, organizationId, query } = params;
	const review = params.open && !params.rejectedView;
	const rejected = params.open && params.rejectedView;
	return {
		pending: useProposalInboxGroup<Row>({
			projectId,
			organizationId,
			query,
			group: "pending",
			enabled: review,
		}),
		inFlight: useProposalInboxGroup<Row>({
			projectId,
			organizationId,
			query,
			group: "inFlight",
			enabled: review,
		}),
		failed: useProposalInboxGroup<Row>({
			projectId,
			organizationId,
			query,
			group: "failed",
			enabled: review,
		}),
		backlog: useProposalInboxGroup<Row>({
			projectId,
			organizationId,
			query,
			group: "backlog",
			enabled: rejected,
		}),
	};
}

/** A proposal's list row from any loaded inbox page, if one is loaded. */
export function findCachedProposalRow<Row extends { id: string }>(
	queryClient: QueryClient,
	projectId: string,
	organizationId: string | null,
	proposalId: string,
): Row | undefined {
	const cached = queryClient.getQueriesData<
		InfiniteData<ProposalInboxPage<Row>>
	>({ queryKey: [PROPOSAL_INBOX_LIST_KEY, projectId, organizationId] });
	for (const [, data] of cached) {
		for (const page of data?.pages ?? []) {
			const row = page.proposals.find(
				(proposal) => proposal.id === proposalId,
			);
			if (row) {
				return row;
			}
		}
	}
	return undefined;
}
