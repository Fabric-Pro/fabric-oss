"use client";

/**
 * Where the daily retention check files feature-flag cleanup proposals: one
 * project, in any organization, whose Proposal Inbox receives them. Without
 * one, prompted flags keep the copyable ticket draft instead.
 */
import type { ApiRouterClient } from "@repo/api/orpc/router";
import { buildProjectProposalRoute } from "@saas/projects/lib/stories/routes";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

export type CleanupProposalProjectOption = NonNullable<
	Awaited<
		ReturnType<ApiRouterClient["admin"]["featureFlags"]["list"]>
	>["cleanupProposalProject"]
>;

function projectLabel(project: CleanupProposalProjectOption): string {
	return project.organizationName
		? `${project.name} (${project.organizationName})`
		: `${project.name} (personal)`;
}

function projectBasePath(project: CleanupProposalProjectOption): string {
	return project.organizationSlug
		? `/app/${project.organizationSlug}`
		: "/app";
}

function cleanupProposalHref(
	project: CleanupProposalProjectOption,
	proposalId: string,
): string {
	return buildProjectProposalRoute(
		projectBasePath(project),
		project.id,
		proposalId,
	);
}

export function CleanupProposalLink({
	project,
	proposalId,
	flagLabel,
}: {
	project: CleanupProposalProjectOption;
	proposalId: string;
	flagLabel: string;
}) {
	return (
		<p className="text-sm">
			<Link
				className="text-primary underline-offset-4 hover:underline"
				href={cleanupProposalHref(project, proposalId)}
				aria-label={`Cleanup proposal in review for ${flagLabel}`}
			>
				Cleanup proposal in review
			</Link>
		</p>
	);
}

export function CleanupProposalProjectSetting({
	project,
	onSaved,
}: {
	project: CleanupProposalProjectOption | null;
	onSaved: (project: CleanupProposalProjectOption | null) => void;
}) {
	const [search, setSearch] = useState("");
	const results = useQuery({
		...orpc.admin.featureFlags.searchCleanupProposalProjects.queryOptions({
			input: { search },
		}),
		enabled: search.trim().length > 0,
	});
	const save = useMutation({
		...orpc.admin.featureFlags.setCleanupProposalProject.mutationOptions(),
		onSuccess: ({ cleanupProposalProject }) => {
			setSearch("");
			onSaved(cleanupProposalProject);
		},
		onError: (error: Error) => {
			toast.error("Failed to update the cleanup proposals project", {
				description: error.message,
			});
		},
	});

	return (
		<section
			aria-labelledby="cleanup-proposals-project-heading"
			className="space-y-2 rounded-lg border p-4"
		>
			<h2
				id="cleanup-proposals-project-heading"
				className="font-medium text-sm"
			>
				Cleanup proposals project
			</h2>
			<p className="text-muted-foreground text-sm">
				When a flag is due for cleanup, an AI review of the flag and its
				repository usage files a proposal in this project’s Proposal
				Inbox. Nothing is removed or sent to a PM tool automatically.
			</p>
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<span>
					{project ? projectLabel(project) : "No project selected"}
				</span>
				{project && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={save.isPending}
						onClick={() => save.mutate({ projectId: null })}
					>
						Clear
					</Button>
				)}
			</div>
			<Input
				type="search"
				placeholder="Search projects by name or organization"
				aria-label="Search projects for cleanup proposals"
				value={search}
				onChange={(event) => setSearch(event.target.value)}
			/>
			{search.trim() && results.data?.projects.length === 0 && (
				<p className="text-muted-foreground text-sm">
					No projects match.
				</p>
			)}
			{search.trim() && (results.data?.projects.length ?? 0) > 0 && (
				<ul
					aria-label="Matching projects"
					className="divide-y rounded-md border"
				>
					{results.data?.projects.map((option) => (
						<li
							key={option.id}
							className="flex items-center justify-between gap-2 p-2 text-sm"
						>
							<span>{projectLabel(option)}</span>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={save.isPending}
								aria-label={`Use ${projectLabel(option)} for cleanup proposals`}
								onClick={() =>
									save.mutate({ projectId: option.id })
								}
							>
								Use project
							</Button>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
