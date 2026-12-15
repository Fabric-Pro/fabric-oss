"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { ExternalLinkIcon, GitPullRequestArrowIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { buildStoryDetailsRoute } from "../../lib/stories/routes";

interface Props {
	projectId: string;
	organizationId: string;
	basePath: string;
	canUpdateStories: boolean;
}

export function ImplementationCandidatesReview({
	projectId,
	organizationId,
	basePath,
	canUpdateStories,
}: Props) {
	const [open, setOpen] = useState(false);
	const queryClient = useQueryClient();
	const queryKey = ["implementation-candidates", projectId, organizationId];
	const query = useQuery({
		queryKey,
		queryFn: () =>
			orpcClient.projects.stories.listImplementationCandidates({
				projectId,
				organizationId,
			}),
		enabled: open,
		staleTime: 0,
	});
	const dismiss = useMutation({
		mutationFn: (evidence: {
			candidateId: string;
			mergeCommitSha: string;
			mergedAt: Date;
		}) =>
			orpcClient.projects.stories.dismissImplementationCandidate({
				projectId,
				organizationId,
				...evidence,
			}),
		onSuccess: (result) => {
			toast.info(
				result.dismissed
					? "Implementation flag dismissed"
					: "This evidence has changed. The list has been refreshed.",
			);
			void queryClient.invalidateQueries({ queryKey });
		},
		onError: (error) => toast.error(error.message),
	});

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					variant="ghost"
					title="Review implementation"
					className="gap-1.5 px-2 text-xs text-muted-foreground max-sm:w-8"
					size="sm"
					data-onboarding-target="roadmap-implementation-review"
				>
					<GitPullRequestArrowIcon aria-hidden className="size-4" />
					<span className="max-sm:sr-only">
						Review implementation
					</span>
				</Button>
			</DialogTrigger>
			<DialogContent className="max-h-screen overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Possibly already implemented</DialogTitle>
					<DialogDescription>
						These linked implementation pull requests merged into
						the repository’s monitored branch. Review the current
						requirements before hiding a work item.
					</DialogDescription>
				</DialogHeader>
				{query.isPending && (
					<p role="status">Loading implementation evidence…</p>
				)}
				{query.isError && (
					<div role="alert" className="space-y-2">
						<p>Implementation evidence could not be loaded.</p>
						<Button
							variant="outline"
							size="sm"
							onClick={() => void query.refetch()}
						>
							Retry
						</Button>
					</div>
				)}
				{query.isSuccess && query.data.candidates.length === 0 && (
					<p className="text-sm text-muted-foreground">
						There are no current flags. The daily scan checks recent
						GitHub implementation runs that captured the work item’s
						scope.
					</p>
				)}
				{query.isSuccess && query.data.candidates.length > 0 && (
					<div className="space-y-4">
						<p className="text-sm text-muted-foreground">
							A merge can cover part of a work item. Open the item
							to review its current content, then choose Hidden in
							its stage control. Project approval rules still
							apply.
						</p>
						<ul className="space-y-3">
							{query.data.candidates.map((candidate) => (
								<li
									key={candidate.id}
									className="space-y-3 rounded-lg border p-4"
								>
									<div>
										<h3 className="font-medium">
											{candidate.story.identifier} ·{" "}
											{candidate.story.title}
										</h3>
										<p className="text-sm text-muted-foreground">
											{candidate.repositoryOwner}/
											{candidate.repositoryName} →{" "}
											{candidate.integrationBranch}
										</p>
									</div>
									<a
										href={candidate.pullRequestUrl}
										target="_blank"
										rel="noopener noreferrer"
										className="inline-flex items-center gap-1 text-sm text-primary underline underline-offset-4"
									>
										Pull request #
										{candidate.pullRequestNumber}
										<ExternalLinkIcon
											aria-hidden
											className="size-3"
										/>
									</a>
									<p className="text-xs text-muted-foreground">
										Merged{" "}
										<time
											dateTime={candidate.mergedAt.toISOString()}
										>
											{candidate.mergedAt.toLocaleString()}
										</time>{" "}
										· commit{" "}
										{candidate.mergeCommitSha.slice(0, 12)}
									</p>
									<div className="flex flex-wrap gap-2">
										<Button
											variant="outline"
											size="sm"
											asChild
										>
											<Link
												href={buildStoryDetailsRoute(
													basePath,
													projectId,
													candidate.storyId,
												)}
												onClick={() => setOpen(false)}
											>
												{canUpdateStories
													? "Review and hide"
													: "View work item"}
											</Link>
										</Button>
										{canUpdateStories && (
											<Button
												variant="ghost"
												size="sm"
												disabled={dismiss.isPending}
												onClick={() =>
													dismiss.mutate({
														candidateId:
															candidate.id,
														mergeCommitSha:
															candidate.mergeCommitSha,
														mergedAt:
															candidate.mergedAt,
													})
												}
											>
												Dismiss
											</Button>
										)}
									</div>
								</li>
							))}
						</ul>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
