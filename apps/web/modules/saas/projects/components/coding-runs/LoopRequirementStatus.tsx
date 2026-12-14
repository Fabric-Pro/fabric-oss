"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { cn } from "@ui/lib";
import { RefreshCwIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { LoopRunView } from "../../lib/loop-runs";

function watchNetwork(change: () => void) {
	window.addEventListener("online", change);
	window.addEventListener("offline", change);
	return () => {
		window.removeEventListener("online", change);
		window.removeEventListener("offline", change);
	};
}

const labels = {
	story: "Story or open tasks",
	criteria: "Acceptance criteria",
	stack: "Technology stack",
	decision: "Selected decisions",
};

type Props = {
	runId: string;
	organizationId: string;
	projectId: string;
	storyId: string;
	sessionId: string;
	closed: boolean;
};

export function LoopRequirementStatus({
	run,
	closed = false,
}: {
	run: LoopRunView;
	closed?: boolean;
}) {
	const offline = useSyncExternalStore(
		watchNetwork,
		() => !navigator.onLine,
		() => false,
	);
	const { projectId, storyId, organizationId, providerSessionId } = run;
	if (!projectId || !storyId || !organizationId || !providerSessionId) {
		return null;
	}
	if (offline) {
		return (
			<output className="text-xs">Reconnect to check requirements</output>
		);
	}
	return (
		<RequirementCheck
			runId={run.id}
			projectId={projectId}
			storyId={storyId}
			organizationId={organizationId}
			sessionId={providerSessionId}
			closed={closed}
		/>
	);
}
function RequirementCheck({
	runId,
	organizationId,
	projectId,
	storyId,
	sessionId,
	closed,
}: Props) {
	const requirementCheck = { projectId, storyId, sessionId };
	const query = useQuery({
		queryKey: [
			"loop-requirements",
			organizationId,
			runId,
			requirementCheck,
			closed,
		],
		staleTime: 0,
		refetchOnReconnect: "always",
		gcTime: 0,
		retry: false,
		refetchOnMount: "always",
		refetchOnWindowFocus: "always",
		// The parent reads runner progress every three seconds. The requirements
		// only need a periodic comparison while active, or a check on reopening.
		refetchInterval: closed ? false : 60000,
		queryFn: async () => {
			const run = await orpcClient.codingRuns.get({
				id: runId,
				organizationId,
				requirementCheck,
			});
			if (
				run.id !== runId ||
				run.provider !== "LOOP" ||
				run.projectId !== projectId ||
				run.storyId !== storyId ||
				run.providerSessionId !== sessionId ||
				run.organizationId !== organizationId ||
				!run.loopRequirements
			) {
				throw new Error("Requirements unavailable");
			}
			return run.loopRequirements;
		},
	});
	const report =
		query.isFetchedAfterMount &&
		query.isSuccess &&
		!query.isPaused &&
		query.data.state === "checked"
			? query.data
			: null;
	const changed = !!report?.changed.length;
	const status = query.isPaused
		? "Reconnect to check requirements"
		: query.isPending || (query.isFetching && !query.isFetchedAfterMount)
			? "Checking requirements…"
			: !report
				? "Requirements could not be verified"
				: changed
					? "Requirements need review"
					: report.restricted
						? "Some requirements could not be verified"
						: "Requirements match the submitted task";
	return (
		<section
			aria-label="Submitted requirements"
			className={cn(
				"rounded-md border bg-muted/20 p-2 text-xs [overflow-wrap:anywhere]",
				changed && "border-amber-600/50 bg-amber-500/5",
			)}
		>
			<div className="flex flex-wrap items-center justify-between gap-1">
				<output className="font-medium">{status}</output>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					disabled={query.isFetching || query.isPaused}
					onClick={() => void query.refetch()}
					aria-label="Recheck requirements"
				>
					<RefreshCwIcon aria-hidden className="size-3" />
					Recheck
				</Button>
			</div>
			{report && (
				<>
					{changed && (
						<>
							<ul className="list-disc space-y-1 ps-4">
								{report.changed.map((part) => (
									<li key={part}>{labels[part]}</li>
								))}
							</ul>
							<p className="mt-2">
								The submitted task is unchanged. Review the
								differences before approving the plan or PR.
							</p>
						</>
					)}
					{report.restricted && (
						<p>
							Decision access is required to compare selected
							decisions.
						</p>
					)}
					{report.references.length > 0 && (
						<ul className="mt-1 space-y-1">
							{report.references.map((ref) => (
								<li key={ref.submitted}>
									<code>{ref.submitted}</code>
									{ref.changed &&
										(ref.current === ref.submitted ? (
											" · Text changed"
										) : (
											<>
												{" "}
												→ <code>{ref.current}</code>
											</>
										))}
								</li>
							))}
						</ul>
					)}
					{report.missingDecision && (
						<p className="mt-1">
							A selected decision is missing from the current
							preview.
						</p>
					)}
				</>
			)}
		</section>
	);
}
