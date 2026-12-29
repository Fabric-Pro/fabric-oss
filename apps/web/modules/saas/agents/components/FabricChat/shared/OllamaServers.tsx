"use client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { RefreshCwIcon } from "lucide-react";
import { chatModelQueryOptions } from "./use-provider-pick-status";

export function OllamaServers({
	organizationId,
	onSetup,
}: {
	organizationId: string;
	onSetup?: () => void;
}) {
	const { data, refetch, isFetching } = useQuery({
		...chatModelQueryOptions(organizationId),
		staleTime: 15000,
		retry: false,
	});
	const servers = data?.ollamaServers ?? [];
	const setup = onSetup && (
		<Button type="button" size="sm" variant="outline" onClick={onSetup}>
			Set up Ollama
		</Button>
	);
	if (!servers.length) {
		return setup ? (
			<div className="flex flex-wrap items-center justify-between gap-3 text-sm">
				<span>Use a local model without an API key</span>
				{setup}
			</div>
		) : null;
	}
	return (
		<section className="space-y-2" aria-label="Ollama servers">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-medium">Ollama servers</h3>
				<div className="flex items-center gap-2">
					<button
						type="button"
						className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-portal-hover disabled:opacity-60"
						disabled={isFetching}
						onClick={() => void refetch()}
					>
						<RefreshCwIcon className="size-3.5" aria-hidden />
						{isFetching ? "Checking…" : "Refresh"}
					</button>
					{setup}
				</div>
			</div>
			<p className="text-xs text-muted-foreground">
				Choose a model in Stella for one chat. Setup changes the shared
				provider. Your administrator manages this server list.
			</p>
			<ul className="divide-y rounded-lg border bg-card px-4">
				{servers.map((s) => (
					<li
						key={s.name}
						className="flex items-baseline justify-between gap-3 py-3 text-sm"
					>
						<span className="break-words">{s.name}</span>
						<span className="text-xs text-muted-foreground">
							{s.online
								? `${s.models.length} chat ${s.models.length === 1 ? "model" : "models"}`
								: "Unavailable"}
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}
