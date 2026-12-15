"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { CodeIcon, PanelsTopLeftIcon, SparklesIcon } from "lucide-react";
import { toast } from "sonner";
import { asProviderMetadata } from "../../lib/implementation-session-runtime";
import { CodingRunTimeline } from "./CodingRunTimeline";

interface CodingRunDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	codingRunId: string;
	organizationId?: string | null;
	featureTitle?: string | null;
	onExpand?: (storyId: string, runId: string) => void;
}

export function CodingRunDialog({
	open,
	onOpenChange,
	codingRunId,
	organizationId,
	onExpand,
	featureTitle,
}: CodingRunDialogProps) {
	const queryClient = useQueryClient();
	// The timeline's query: the same key and fetch, so this reads its cache.
	const { data: run, isError } = useQuery({
		queryKey: ["codingRun", codingRunId],
		enabled: open && !!codingRunId,
		queryFn: () =>
			orpcClient.codingRuns.get({
				id: codingRunId,
				organizationId: organizationId ?? null,
			}),
	});
	const isLoopRun = run?.provider === "LOOP";

	const cancelMutation = useMutation({
		mutationFn: () =>
			orpcClient.codingRuns.cancel({
				id: codingRunId,
				organizationId: organizationId ?? null,
			}),
		onSuccess: (result) => {
			queryClient.invalidateQueries({
				queryKey: ["codingRun", codingRunId],
			});
			toast.success(
				result.status === "cancelling"
					? "Cancellation requested; waiting for the agent to stop"
					: "Coding run cancelled",
			);
		},
		onError: () => {
			toast.error("Failed to cancel coding run");
		},
	});

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader className="space-y-4 text-left">
					<div className="flex items-start gap-3">
						<div className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 shadow-sm">
							<CodeIcon className="size-5 text-primary" />
						</div>
						<div className="min-w-0 flex-1 space-y-2 pr-8">
							<div className="flex flex-wrap items-center gap-2">
								<Badge
									variant="outline"
									className="rounded-full border-primary/20 bg-primary/5 px-2.5 py-0.5 text-[11px] uppercase tracking-wide text-primary-active"
								>
									<SparklesIcon className="mr-1 size-3" />
									{isLoopRun
										? "Fabric Loop"
										: "Fabric Agents Session"}
								</Badge>
								{isLoopRun &&
									!isError &&
									onExpand &&
									run.storyId &&
									asProviderMetadata(run.providerMetadata)
										?.privateSession !== true && (
										<Button
											variant="outline"
											size="sm"
											onClick={() =>
												onExpand(run.storyId, run.id)
											}
										>
											<PanelsTopLeftIcon aria-hidden />
											Open workbench
										</Button>
									)}
							</div>
							<DialogTitle className="text-xl leading-tight sm:text-2xl">
								Implementation session
							</DialogTitle>
							<DialogDescription className="max-w-[56ch] text-sm leading-6">
								{isLoopRun
									? "Follow the Fabric Loop's work on this feature: its plan, its status and its pull request. The code and the agents' conversation stay on the Loop server."
									: "Track work on Fabric Agents, read the remote conversation, continue completed work, and inspect the pull request. Resolve native approvals in the authenticated Fabric Agents client."}
							</DialogDescription>
							{featureTitle && (
								<div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
									<p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
										Feature
									</p>
									<p className="mt-1 line-clamp-2 text-sm font-medium text-foreground">
										{featureTitle}
									</p>
								</div>
							)}
							{!featureTitle && (
								<p className="text-xs text-muted-foreground">
									Live status, runtime metadata, and activity
									for the current implementation session.
								</p>
							)}
						</div>
					</div>
				</DialogHeader>

				<div className="rounded-lg border border-border/60 bg-card/70 p-4 shadow-sm">
					<CodingRunTimeline
						codingRunId={codingRunId}
						organizationId={organizationId}
						onCancel={() => cancelMutation.mutate()}
					/>
				</div>
			</DialogContent>
		</Dialog>
	);
}
