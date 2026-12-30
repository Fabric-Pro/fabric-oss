"use client";

import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { AlertTriangle, Check, Plus } from "lucide-react";
import Link from "next/link";
import {
	type DataConnectionProvider,
	getProviderMetadata,
} from "../lib/providers";
import type { ProviderHealthStatusValue } from "./ProviderHealthBadge";
import { ProviderIcon } from "./ProviderIcon";

interface ProviderCardProps {
	provider: DataConnectionProvider;
	href: string;
	hasSearchConnection: boolean;
	hasActionConnection?: boolean;
	/** The action connection exists but its grant died: reconnect needed. */
	actionNeedsReconnect?: boolean;
	actionLabel?: string;
	health?: ProviderHealthStatusValue | null;
}

const HEALTH_PIP_CONFIG: Partial<
	Record<ProviderHealthStatusValue, { class: string; label: string }>
> = {
	DEGRADED: { class: "bg-[var(--fab-warn)]", label: "Degraded" },
	PARTIAL_OUTAGE: { class: "bg-destructive/70", label: "Partial outage" },
	MAJOR_OUTAGE: { class: "bg-destructive", label: "Major outage" },
	MAINTENANCE: { class: "bg-muted-foreground", label: "Maintenance" },
};

/** The tile every integration renders in, shared with the action-only card. */
export function IntegrationTile({
	href,
	icon,
	name,
	description,
	connected,
	partial = false,
	needsReconnect = false,
	pip,
	testId,
	scroll,
}: {
	href: string;
	icon: React.ReactNode;
	name: string;
	description: string;
	connected: boolean;
	partial?: boolean;
	/** A stored connection that must be reconnected; wins over `connected`. */
	needsReconnect?: boolean;
	pip?: { class: string; label: string } | null;
	testId?: string;
	scroll?: boolean;
}) {
	return (
		<Link
			href={href}
			scroll={scroll}
			data-testid={testId}
			className="group flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-3 hover:bg-muted/70 focus-visible:bg-muted/70 motion-safe:transition-colors"
		>
			<span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-border/70 bg-card [&>svg]:size-5 [&>img]:size-5">
				{icon}
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<div className="flex items-center justify-between gap-2">
					<span className="flex min-w-0 flex-1 items-center gap-2">
						<span className="truncate text-[14px] font-medium leading-5 text-foreground">
							{name}
						</span>
						{pip ? (
							<TooltipProvider delayDuration={150}>
								<Tooltip>
									<TooltipTrigger asChild>
										<span
											role="img"
											aria-label={`${name} provider status: ${pip.label}`}
											className={cn(
												"size-1.5 shrink-0 rounded-full",
												pip.class,
											)}
										/>
									</TooltipTrigger>
									<TooltipContent className="text-xs">
										{name}: {pip.label}
									</TooltipContent>
								</Tooltip>
							</TooltipProvider>
						) : null}
					</span>
				</div>
				<p
					title={description}
					className="line-clamp-2 text-[13px] leading-5 text-muted-foreground [overflow-wrap:anywhere]"
				>
					{description}
				</p>
			</div>
			{needsReconnect ? (
				<span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-destructive/10 px-1.5 text-destructive">
					<AlertTriangle className="size-3" aria-hidden="true" />
					<span className="text-[11px] leading-none">Reconnect</span>
					<span className="sr-only">needed</span>
				</span>
			) : connected ? (
				<span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 text-muted-foreground">
					<Check className="size-3" aria-hidden="true" />
					<span className="sr-only">
						{partial ? "Partly connected" : "Connected"}
					</span>
					{partial ? (
						<span className="text-[11px] leading-none">Partly</span>
					) : null}
				</span>
			) : (
				<>
					<Plus
						className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
						aria-hidden="true"
					/>
					<span className="sr-only">Not connected</span>
				</>
			)}
		</Link>
	);
}

export function ProviderCard({
	provider,
	href,
	hasSearchConnection,
	hasActionConnection = false,
	actionNeedsReconnect = false,
	health,
}: ProviderCardProps) {
	const metadata = getProviderMetadata(provider);
	// Dropbox's tile is handed the person's own Dropbox connection (Fizzy
	// #2808) as `hasActionConnection`; it is complete on its own, with no
	// search source to add.
	const isFullyConnected =
		provider === "DROPBOX"
			? hasActionConnection
			: hasSearchConnection &&
				(!metadata.actionable || hasActionConnection);
	const hasAnyConnection = hasSearchConnection || hasActionConnection;
	const pip = health ? (HEALTH_PIP_CONFIG[health] ?? null) : null;

	return (
		<IntegrationTile
			href={href}
			icon={<ProviderIcon provider={provider} bare className="size-7" />}
			name={metadata.name}
			description={metadata.dataTypes.join(" · ") || metadata.description}
			connected={hasAnyConnection}
			partial={hasAnyConnection && !isFullyConnected}
			needsReconnect={actionNeedsReconnect}
			pip={pip}
		/>
	);
}
