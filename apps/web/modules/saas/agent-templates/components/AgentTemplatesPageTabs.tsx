"use client";

import { RobotIcon } from "@saas/shared/components/icons/RobotIcon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ui/components/tabs";
import { LayoutGridIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback } from "react";
import { AgentTemplatesHero } from "./AgentTemplatesHero";
import { AgentTemplatesList } from "./AgentTemplatesList";

const MyAgentsList = dynamic(
	() => import("./MyAgentsList").then((m) => m.MyAgentsList),
	{
		loading: () => (
			<output className="text-sm text-muted-foreground">
				Loading agents…
			</output>
		),
	},
);

type Props = {
	organizationId: string;
	basePath?: string;
};

export function AgentTemplatesPageTabs({
	organizationId,
	basePath = "/app/agent-templates",
}: Props) {
	const pathname = usePathname();
	const searchParams = useSearchParams();

	const handleTabChange = useCallback(
		(value: string) => {
			const params = new URLSearchParams(searchParams.toString());
			if (value === "gallery") {
				params.delete("tab");
			} else {
				params.set("tab", value);
			}
			const qs = params.toString();
			if (window.location.search.slice(1) === qs) {
				return;
			}
			window.history.pushState(
				null,
				"",
				`${pathname}${qs ? `?${qs}` : ""}`,
			);
		},
		[pathname, searchParams],
	);

	return (
		<div className="space-y-4">
			<AgentTemplatesHero />
			<Tabs
				activationMode="manual"
				value={
					searchParams.get("tab") === "agents" ? "agents" : "gallery"
				}
				onValueChange={handleTabChange}
				className="w-full"
			>
				<TabsList className="mb-4 h-auto w-full justify-start gap-5 rounded-none border-b bg-transparent p-0">
					<TabsTrigger
						value="gallery"
						className="gap-1.5 rounded-none border-b-2 border-transparent px-0 py-2 text-[13px] font-normal data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
					>
						<LayoutGridIcon className="size-3.5" />
						Gallery
					</TabsTrigger>
					<TabsTrigger
						value="agents"
						className="gap-1.5 rounded-none border-b-2 border-transparent px-0 py-2 text-[13px] font-normal data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
					>
						<RobotIcon className="size-3.5" />
						My agents
					</TabsTrigger>
				</TabsList>

				<TabsContent value="gallery" className="mt-0">
					<AgentTemplatesList
						organizationId={organizationId}
						basePath={basePath}
					/>
				</TabsContent>

				<TabsContent value="agents" className="mt-0">
					<div className="space-y-4">
						<MyAgentsList
							organizationId={organizationId}
							basePath={basePath}
						/>
					</div>
				</TabsContent>
			</Tabs>
		</div>
	);
}
