"use client";

import { SavedCredentialsView } from "@saas/credential-manager/components/SavedCredentialsView";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { PageHeader } from "@saas/shared/components/PageHeader";
import { Button } from "@ui/components/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { cn } from "@ui/lib";
import { CircleHelp } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback } from "react";
import { ConnectionsPageContent } from "./ConnectionsPageContent";
import { RequestConnectionDialog } from "./RequestConnectionDialog";

const McpServersView = dynamic(
	() =>
		import("@saas/mcp/components/McpServersView").then(
			(m) => m.McpServersView,
		),
	{
		ssr: false,
		loading: () => (
			<output className="py-6 text-sm text-muted-foreground">
				Loading MCP servers…
			</output>
		),
	},
);

type Tab = "all" | "integrations" | "mcp" | "credentials";

const TABS: { value: Tab; label: string }[] = [
	{ value: "all", label: "All" },
	{ value: "integrations", label: "Integrations" },
	{ value: "mcp", label: "MCP servers" },
	// Shown only while the CREDENTIAL_MANAGER flag is on.
	{ value: "credentials", label: "Credentials" },
];

export function ConnectionsTabs({
	settingsBasePath,
	apiKeysHref,
	organizationId,
	requestConnectionEnabled,
}: {
	/** Where provider and action detail pages live (they stay under Settings). */
	settingsBasePath: string;
	apiKeysHref: string;
	organizationId?: string | null;
	requestConnectionEnabled?: boolean;
}) {
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const credentialManagerEnabled = useFeatureFlag("CREDENTIAL_MANAGER");
	const rawTab = params.get("tab");
	const tab: Tab =
		rawTab === "mcp"
			? "mcp"
			: rawTab === "integrations"
				? "integrations"
				: rawTab === "credentials" &&
						credentialManagerEnabled &&
						organizationId
					? "credentials"
					: "all";
	const visibleTabs = TABS.filter(
		(t) =>
			t.value !== "credentials" ||
			(credentialManagerEnabled && Boolean(organizationId)),
	);
	const serverParam = params.get("server") ?? "";

	const setup = serverParam ? null : params.get("setup");
	const handleServerParamConsumed = useCallback(() => {
		const query = new URLSearchParams(params.toString());
		if (query.has("server") || query.has("setup")) {
			query.delete("server");
			query.delete("setup");
			const qs = query.toString();
			router.replace(qs ? `${pathname}?${qs}` : pathname, {
				scroll: false,
			});
		}
	}, [params, pathname, router]);

	const select = (next: Tab) => {
		const query = new URLSearchParams(params.toString());
		query.delete("server");
		query.delete("setup");
		if (next === "all") {
			query.delete("tab");
		} else {
			query.set("tab", next);
		}
		const qs = query.toString();
		router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
	};

	const typeTabs = (
		<fieldset className="flex min-w-0 gap-5 overflow-x-auto border-b border-border">
			<legend className="sr-only">Connection type</legend>
			{visibleTabs.map((t) => (
				<button
					key={t.value}
					type="button"
					aria-pressed={tab === t.value}
					onClick={() => select(t.value)}
					className={cn(
						"shrink-0 border-b-2 px-0.5 py-2 text-[13px] font-medium focus-visible:outline-offset-[-2px] motion-safe:transition-colors",
						tab === t.value
							? "border-foreground text-foreground"
							: "border-transparent text-muted-foreground hover:text-foreground",
					)}
				>
					{t.label}
				</button>
			))}
		</fieldset>
	);
	const help = (
		<Popover>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className="gap-1.5 rounded-lg text-[13px] font-normal text-muted-foreground"
					aria-label="Connections help"
				>
					<CircleHelp aria-hidden className="size-4" />
					<span className="hidden sm:inline">How it works</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				aria-label="Connections help"
				className="w-[min(21rem,90vw)] space-y-3 rounded-xl p-4 text-[13px] leading-5 text-muted-foreground"
			>
				<div>
					<p className="font-medium text-foreground">
						Connect an app
					</p>
					<p>
						Choose an integration like GitHub or Slack to let Stella
						search content or take actions with your permissions.
					</p>
				</div>
				<div>
					<p className="font-medium text-foreground">
						Add custom tools
					</p>
					<p>
						Choose MCP servers for tools that support the Model
						Context Protocol.
					</p>
				</div>
				<div>
					<p className="font-medium text-foreground">
						Use Fabric in another app
					</p>
					<p>
						Connect to{" "}
						<code className="select-all font-sans text-foreground">
							https://fabric.pro/mcp
						</code>{" "}
						with a Fabric{" "}
						<Link
							href={apiKeysHref}
							className="text-foreground underline underline-offset-2"
						>
							API key
						</Link>
						.
					</p>
				</div>
			</PopoverContent>
		</Popover>
	);
	return (
		<div className="min-w-0 space-y-4">
			{/* The MCP tab has its own guided tour. Keep both launcher IDs explicit. */}
			{tab === "mcp" ? (
				<PageHeader
					title="Connections"
					actions={help}
					className="!flex-row items-center justify-between !border-0 !pb-0"
					getStartedPageId="mcp-servers"
				/>
			) : (
				<PageHeader
					title="Connections"
					actions={help}
					className="!flex-row items-center justify-between !border-0 !pb-0"
					getStartedPageId="integrations"
				/>
			)}
			{typeTabs}
			{tab === "credentials" && organizationId ? (
				<SavedCredentialsView organizationId={organizationId} />
			) : tab === "mcp" ? (
				<>
					<McpServersView
						organizationId={organizationId}
						initialRegistrySearch={serverParam}
						factorySetup={
							setup === "happypath" ||
							setup === "superplane-cloud" ||
							setup === "custom"
								? setup
								: undefined
						}
						onServerParamConsumed={handleServerParamConsumed}
					/>
					{requestConnectionEnabled && <RequestConnectionDialog />}
				</>
			) : (
				<ConnectionsPageContent
					key={organizationId}
					organizationId={organizationId}
					settingsBasePath={settingsBasePath}
					apiKeysHref={apiKeysHref}
					basePath={pathname}
					view={tab === "credentials" ? "all" : tab}
					requestConnectionEnabled={requestConnectionEnabled}
				/>
			)}
		</div>
	);
}
