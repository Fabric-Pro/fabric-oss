"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { AlertTriangleIcon, CircleXIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

type Check = {
	id: string;
	status: "ok" | "warning" | "error";
	code?: string;
	title: string;
	detail: string;
	fix?: string;
};

/**
 * Whether a Fabric Loop server can turn work into pull requests now: "Ready"
 * or "Needs attention (n)" with each check's fix. Read on Check, or at once
 * when `auto` (the server chosen to send work to, or one just connected);
 * never for every server. A failure to read says so here and never blocks
 * anything by itself (`afterConnect`: the server is connected either way).
 */
export function LoopReadinessPanel({
	projectId,
	organizationId,
	serverId,
	repo,
	auto = false,
	afterConnect = false,
}: {
	projectId: string;
	organizationId?: string | null;
	serverId: string;
	repo?: string | null;
	auto?: boolean;
	afterConnect?: boolean;
}) {
	const query = useMachineReadiness(
		{ projectId, organizationId, serverId, repo },
		auto,
	);
	// a Check pressed: its failure is said, never "press Check" again
	const [checked, setChecked] = useState(false);
	// a failed read is said even after an earlier answer (TanStack keeps the old
	// data through a failed refetch): never a stale "Ready"
	const answer = query.isError ? undefined : query.data;
	const attention = answer?.available
		? answer.checks.filter((check) => check.status !== "ok")
		: [];

	return (
		<section
			aria-label="Loop readiness"
			className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3 text-sm"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="font-medium">
					{query.isFetching
						? "Checking the Loop server…"
						: !answer
							? query.isError
								? afterConnect && !checked
									? "Connected; press Check to see readiness"
									: readError(query.error)
								: "Readiness not checked yet"
							: !answer.available
								? "Readiness isn't available on this server (an older version)"
								: answer.ready && answer.canDispatch === false
									? !repo
										? "Choose a repository to check dispatch"
										: answer.capacity?.available === 0
											? "Machine busy. Check again when a slot is free."
											: "Cannot confirm repository access, agent roles or free capacity. Check the machine."
									: answer.ready && attention.length === 0
										? "Ready"
										: answer.ready
											? `Ready, with warnings (${attention.length})`
											: `Needs attention (${attention.filter((check) => check.status === "error").length})`}
				</p>
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="h-7 gap-1.5 px-2.5 text-xs"
					loading={query.isFetching}
					onClick={() => {
						setChecked(true);
						void query.refetch();
					}}
				>
					<RefreshCwIcon className="size-3" />
					Check
				</Button>
			</div>
			{answer?.available && answer.capacity && (
				<p>
					{answer.capacity.available} of {answer.capacity.limit}{" "}
					workers available for this repository
				</p>
			)}
			{attention.length > 0 && (
				<ul className="space-y-1.5">
					{attention.map((check) => (
						<ReadinessRow key={check.id} check={check} />
					))}
				</ul>
			)}
		</section>
	);
}

function ReadinessRow({ check }: { check: Check }) {
	const Icon = check.status === "error" ? CircleXIcon : AlertTriangleIcon;
	return (
		<li className="flex gap-2">
			<Icon
				aria-hidden
				className={`mt-0.5 size-4 shrink-0 ${
					check.status === "error"
						? "text-destructive"
						: "text-amber-700 dark:text-amber-400"
				}`}
			/>
			<div className="min-w-0 space-y-0.5">
				<p>
					<span className="font-medium">{check.title}</span>:{" "}
					{check.detail}
				</p>
				{check.fix && (
					<p className="text-xs text-muted-foreground">{check.fix}</p>
				)}
			</div>
		</li>
	);
}

function readError(error: unknown): string {
	const message =
		error && typeof error === "object" && "message" in error
			? String((error as { message: unknown }).message)
			: "";
	return message || "Fabric could not read this server's readiness.";
}

type Target = {
	projectId: string;
	organizationId?: string | null;
	serverId: string;
	repo?: string | null;
};
export function useMachineReadiness(
	{ projectId, organizationId, serverId, repo }: Target,
	auto: boolean,
) {
	return useQuery({
		queryKey: [
			"loopReadiness",
			projectId,
			organizationId ?? null,
			serverId,
			repo ?? null,
		],
		queryFn: () =>
			orpcClient.codingRuns.remoteServers.readiness({
				projectId,
				organizationId: organizationId ?? null,
				id: serverId,
				...(repo ? { repo } : {}),
			}),
		enabled: auto,
		retry: false,
		staleTime: 60_000,
	});
}

// Observe the visible picker's cache entry. No second request or independent
// state that can drift when switching tasks or machines.
export function MachineDispatchGate({
	target,
	children,
}: {
	target: Target;
	children: (blocked: boolean) => ReactNode;
}) {
	const query = useMachineReadiness(target, false);
	return children(
		query.isFetching ||
			query.isError ||
			!query.data?.available ||
			!query.data.canDispatch,
	);
}
