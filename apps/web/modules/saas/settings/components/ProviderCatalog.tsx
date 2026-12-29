"use client";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { type ReactNode, useState } from "react";
import {
	getCloudProviders,
	getConfiguredProviderLabel,
	getCustomRemoteProvider,
	getDirectProviders,
	getGatewayProviders,
	type ProviderWithIcon,
} from "../lib/ai-providers";

const providers = [
	...getDirectProviders(),
	...getGatewayProviders(),
	...getCloudProviders(),
	getCustomRemoteProvider(),
];

const listed = new Set<string>(providers.map((p) => p.id));
interface SavedProvider {
	provider: string;
	displayName?: string | null;
	isDefault?: boolean;
	purpose?: string | null;
}
export function ProviderCatalog({
	saved = [],
	renderProvider,
	canSwitch,
	onSwitch,
	switchPending,
}: {
	saved?: readonly SavedProvider[];
	renderProvider: (provider: ProviderWithIcon) => ReactNode;
	canSwitch: (id: string) => boolean;
	onSwitch: (id: string) => void;
	switchPending: boolean;
}) {
	const [search, setSearch] = useState("");
	const term = search.trim().toLowerCase();
	const byId = new Map(saved.map((p) => [p.provider, p]));
	const connected: ProviderWithIcon[] = [];
	const available: ProviderWithIcon[] = [];
	for (const p of providers) {
		const config = byId.get(p.id);
		if (
			term &&
			![
				p.name,
				p.id,
				p.category,
				p.description,
				p.id === "CUSTOM"
					? "local models self-hosted ollama vllm lm studio"
					: undefined,
				config?.displayName,
			].some((value) => value?.toLowerCase().includes(term))
		) {
			continue;
		}
		(config ? connected : available).push(p);
	}
	// Existing providers may no longer be offered for new connections.
	// Keep the saved selection and its original default-switch constraints.
	const other = saved.filter(
		(p) =>
			!listed.has(p.provider) &&
			getConfiguredProviderLabel(p.provider, p.displayName)
				.toLowerCase()
				.includes(term),
	);
	const hasConnected = connected.length + other.length > 0;
	return (
		<div className="space-y-4">
			<Input
				type="search"
				value={search}
				onChange={(event) => setSearch(event.currentTarget.value)}
				aria-label="Find a provider"
				placeholder="Find a provider"
				className="max-w-sm text-base sm:text-sm"
			/>
			{/* Keep rows mounted as status loads, including focused actions. */}
			<div>
				{[
					hasConnected && (
						<h3
							key="connected"
							className="mb-2 text-sm font-medium"
						>
							Connected
						</h3>
					),
					...connected.map(renderProvider),
					...other.map((p) => (
						<div
							key={p.provider}
							className="flex flex-wrap items-center justify-between gap-2 border-b py-3 text-sm"
						>
							<span>
								{getConfiguredProviderLabel(
									p.provider,
									p.displayName,
								)}
							</span>
							{p.isDefault ? (
								<span>Default</span>
							) : (
								saved.length > 1 &&
								p.purpose !== "EMBEDDINGS_ONLY" &&
								canSwitch(p.provider) && (
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={switchPending}
										onClick={() => onSwitch(p.provider)}
									>
										Set Default
									</Button>
								)
							)}
						</div>
					)),
					available.length > 0 && (
						<h3
							key="available"
							className="mb-2 mt-4 first:mt-0 text-sm font-medium"
						>
							Available providers
						</h3>
					),
					...available.map(renderProvider),
				]}
			</div>
			{!available.length && !hasConnected && (
				<output className="text-sm text-muted-foreground">
					No providers match your search.
				</output>
			)}
		</div>
	);
}
