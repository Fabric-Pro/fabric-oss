"use client";

/**
 * Connections: integrations and MCP servers under one roof, as
 * cosmos.augmentcode.com/connector shows them, so a person adding a
 * capability has one place to look. A segmented control switches between
 * the two; the choice lives in the URL (?tab=mcp) so links and the old
 * /settings/mcp route land on the right panel.
 *
 * The page explains itself twice, on purpose. Once up front, as prose under
 * the title, because a newcomer arrives without knowing that "Integration"
 * and "MCP server" are two answers to the same question. Then again at the
 * segmented control, on demand, because that is where the question is
 * actually asked and the prose has usually been scrolled past by then.
 */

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
import { FolderUpIcon, InfoIcon, UploadIcon } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback } from "react";
import { ConnectionsPageContent } from "./ConnectionsPageContent";

const McpServersView = dynamic(
	() =>
		import("@saas/mcp/components/McpServersView").then(
			(m) => m.McpServersView,
		),
	{ ssr: false },
);

type Tab = "all" | "integrations" | "mcp" | "credentials";

const TABS: { value: Tab; label: string }[] = [
	{ value: "all", label: "All" },
	{ value: "integrations", label: "Integrations" },
	{ value: "mcp", label: "MCP servers" },
	// Shown only while the CREDENTIAL_MANAGER flag is on.
	{ value: "credentials", label: "Credentials" },
];

/**
 * The page's own framing, shown above the two setup paths. Kept as one
 * paragraph rather than a bordered callout: it is orientation, not an alert.
 */
const CONNECTIONS_INTRO =
	"Connections let Fabric agents work with tools and systems outside of Fabric. Integrations are Fabric-native connectors for commonly used apps like GitHub, Slack, Jira, Google Drive, and Teams. MCP servers connect Fabric to custom tools, internal systems, databases, scripts, or niche SaaS apps through the Model Context Protocol. Use an Integration when Fabric already supports the service directly; use an MCP server when you need a custom or protocol-based connection.";

/**
 * The last sentence of the intro, repeated at the control. Deliberately the
 * same words rather than a paraphrase — two wordings of one rule is how a
 * reader ends up unsure there is only one rule.
 */
const CONNECTION_TYPE_HINT =
	"Use an Integration when Fabric already supports the service directly; use an MCP server when you need a custom or protocol-based connection.";

const MCP_ACCESS_HINT =
	"Looking to connect external tools to Fabric? Use the Fabric MCP with an";
const MCP_ACCESS_LINK_LABEL = "API key";

export function ConnectionsTabs({
	addHref,
	settingsBasePath,
	apiKeysHref,
	organizationId,
	requestConnectionEnabled,
}: {
	addHref: string;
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
		<div className="flex items-center gap-1">
			<fieldset className="inline-flex rounded-[8px] border border-border bg-background p-0.5">
				<legend className="sr-only">Connection type</legend>
				{visibleTabs.map((t) => (
					<button
						key={t.value}
						type="button"
						aria-pressed={tab === t.value}
						onClick={() => select(t.value)}
						className={cn(
							"rounded-[6px] px-3 py-1 text-sm transition-colors",
							tab === t.value
								? "bg-accent text-foreground"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						{t.label}
					</button>
				))}
			</fieldset>
			<Popover>
				<PopoverTrigger asChild>
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						className="shrink-0 text-muted-foreground"
						// Named for what it explains, not "About": the page can
						// carry several info affordances and "About" identifies
						// none of them to a screen-reader user.
						aria-label="Integrations or MCP servers: which to use"
					>
						<InfoIcon className="size-4" aria-hidden="true" />
					</Button>
				</PopoverTrigger>
				<PopoverContent align="start" className="w-80 text-sm">
					<p className="font-medium">Which one do I need?</p>
					<p className="mt-1 text-muted-foreground text-xs leading-relaxed">
						{CONNECTION_TYPE_HINT}
					</p>
				</PopoverContent>
			</Popover>
		</div>
	);

	return (
		<div className="space-y-6">
			{/*
			 * One route, two tours. `mcp-servers` is its own GET_STARTED_PAGES
			 * entry whose anchors mount only while this tab is selected. Its
			 * launcher used to live on an MCP page hero that this page never
			 * rendered, so the tour had no reachable Compass at all once
			 * /mcp-servers became a redirect; that dead hero is gone now.
			 * The drift test did not catch that: it greps launcher sources for a
			 * literal id, which proves the prop is written, not that it renders.
			 *
			 * Hence two elements rather than one with a computed id: that same
			 * grep only matches `getStartedPageId="..."`, so a ternary inside the
			 * prop would read fine here and silently un-wire both pages there.
			 */}
			{tab === "mcp" ? (
				<PageHeader
					title="Connections"
					getStartedPageId="mcp-servers"
				/>
			) : (
				<PageHeader
					title="Connections"
					getStartedPageId="integrations"
				/>
			)}
			<p className="max-w-2xl text-sm leading-6 text-muted-foreground">
				{CONNECTIONS_INTRO}
			</p>

			{/* Databricks Data Ingestion style Quick-Setup Action Cards */}
			<div className="space-y-2.5">
				<div className="text-[13px] font-semibold text-foreground">
					Quick setup
				</div>
				<div className="grid max-w-4xl grid-cols-1 gap-4 sm:grid-cols-2">
					<button
						type="button"
						onClick={() => select("mcp")}
						className="group flex flex-col items-start rounded-lg border border-border bg-card p-4 text-left shadow-2xs transition-all hover:border-foreground/25 hover:bg-muted/20"
					>
						<div className="flex items-center gap-3">
							<span className="flex size-8 shrink-0 items-center justify-center rounded-[6px] bg-[#1B6EC2] text-white shadow-2xs">
								<UploadIcon
									className="size-4"
									aria-hidden="true"
								/>
							</span>
							<span className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
								Create or modify MCP server
							</span>
						</div>
						<div className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
							Connect custom tools, internal databases, or scripts
							to your workspace through the Model Context
							Protocol.
						</div>
					</button>

					<div className="flex flex-col items-start rounded-lg border border-border bg-card p-4 text-left shadow-2xs transition-all hover:border-foreground/25">
						<div className="flex items-center gap-3">
							<span className="flex size-8 shrink-0 items-center justify-center rounded-[6px] bg-[#1B6EC2] text-white shadow-2xs">
								<FolderUpIcon
									className="size-4"
									aria-hidden="true"
								/>
							</span>
							<span className="text-sm font-semibold text-foreground">
								Connect external tools to Fabric
							</span>
						</div>
						<div className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
							{MCP_ACCESS_HINT}{" "}
							<Link
								href={apiKeysHref}
								className="font-medium text-primary underline underline-offset-4 hover:text-primary-hover"
							>
								{MCP_ACCESS_LINK_LABEL}
							</Link>
							.{" "}
							<span className="italic">
								(https://fabric.pro/mcp)
							</span>
						</div>
					</div>
				</div>
			</div>
			{tab === "credentials" && organizationId ? (
				<div className="space-y-6">
					{typeTabs}
					<SavedCredentialsView organizationId={organizationId} />
				</div>
			) : (
				<ConnectionsPageContent
					addHref={addHref}
					settingsBasePath={settingsBasePath}
					apiKeysHref={apiKeysHref}
					basePath={pathname}
					toolbarStart={typeTabs}
					beforeCatalog={
						tab === "mcp" ? (
							<div className="border-b border-border pb-8">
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
									onServerParamConsumed={
										handleServerParamConsumed
									}
								/>
							</div>
						) : null
					}
					view={tab === "credentials" ? "all" : tab}
					requestConnectionEnabled={requestConnectionEnabled}
				/>
			)}
		</div>
	);
}
