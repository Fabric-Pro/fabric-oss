"use client";

import {
	PROJECT_SETTINGS_SECTIONS,
	type SettingsTab,
} from "@repo/config/project-settings";
import { cn } from "@ui/lib";
import {
	AlertTriangleIcon,
	BookOpenIcon,
	BrainIcon,
	ClockIcon,
	CompassIcon,
	FlaskConicalIcon,
	GlobeIcon,
	LayoutListIcon,
	ListTodoIcon,
	MailIcon,
	MegaphoneIcon,
	PlugIcon,
	ServerCogIcon,
	SettingsIcon,
	SparklesIcon,
	UsersIcon,
	WorkflowIcon,
} from "lucide-react";
import type { ComponentType } from "react";

export type { SettingsTab };

const TAB_ICONS: Record<SettingsTab, ComponentType<{ className?: string }>> = {
	general: SettingsIcon,
	engagement: CompassIcon,
	"ai-assistant": SparklesIcon,
	navigation: LayoutListIcon,
	knowledge: BookOpenIcon,
	development: WorkflowIcon,
	"project-management": ListTodoIcon,
	connections: PlugIcon,
	"agent-runtime": ServerCogIcon,
	members: UsersIcon,
	"time-tracking": ClockIcon,
	retrieval: BrainIcon,
	environments: GlobeIcon,
	testing: FlaskConicalIcon,
	newsletter: MailIcon,
	publishing: MegaphoneIcon,
	danger: AlertTriangleIcon,
};

type StatusMap = Partial<Record<SettingsTab, boolean>>;

type Props = {
	activeTab: SettingsTab;
	onTabChange: (tab: SettingsTab) => void;
	status?: StatusMap;
	/** An amber dot on a tab whose state deserves a second look, with the
	 *  reason as its screen-reader text. */
	attention?: Partial<Record<SettingsTab, string>>;
	showDanger?: boolean;
	/** Gates the QA pair (Environments, Testing) behind the same flag as the QA
	 *  project tab. Both configure QA only, so showing them while the QA page is
	 *  hidden offers settings for a surface the user cannot open. */
	showQa?: boolean;
	/** Gates the Publishing Suite tab on the `PUBLISHING_SUITE` flag as resolved
	 *  for the viewer's organization, same reasoning as `showQa` — no settings
	 *  for a surface the flag hides. */
	showPublishing?: boolean;
	/** Time is tracked on an organization's projects only, so a personal
	 *  project has no Time tracking tab. */
	showTimeTracking?: boolean;
};

export function ProjectSettingsNav({
	activeTab,
	onTabChange,
	status,
	attention,
	showDanger = false,
	showQa = false,
	showPublishing = false,
	showTimeTracking = false,
}: Props) {
	const visibleTabs = PROJECT_SETTINGS_SECTIONS.filter((tab) => {
		if (tab.id === "danger") {
			return showDanger;
		}
		if (tab.id === "environments" || tab.id === "testing") {
			return showQa;
		}
		if (tab.id === "publishing") {
			return showPublishing;
		}
		if (tab.id === "time-tracking") {
			return showTimeTracking;
		}
		return true;
	});

	return (
		<nav
			data-onboarding-target="project-settings-nav"
			className="min-w-0 lg:flex lg:flex-col lg:gap-0.5"
			aria-label="Settings sections"
		>
			<select
				aria-label="Settings section"
				className="h-10 w-full rounded-md border bg-background px-2 text-sm font-medium lg:hidden"
				value={activeTab}
				onChange={(event) => {
					const tab = visibleTabs.find(
						(t) => t.id === event.target.value,
					);
					if (tab) {
						onTabChange(tab.id);
					}
				}}
			>
				{visibleTabs.map((tab) => (
					<option key={tab.id} value={tab.id}>
						{tab.label}
						{attention?.[tab.id] ? ` · ${attention[tab.id]}` : ""}
					</option>
				))}
			</select>
			{visibleTabs.map((tab) => {
				const Icon = TAB_ICONS[tab.id];
				const isDestructive = tab.id === "danger";
				const isActive = activeTab === tab.id;
				const isConfigured = status?.[tab.id];
				const attentionLabel = attention?.[tab.id];

				return (
					<button
						key={tab.id}
						type="button"
						aria-current={isActive ? "page" : undefined}
						title={tab.description}
						onClick={() => onTabChange(tab.id)}
						className={cn(
							"group hidden items-center gap-2 rounded-md lg:flex px-2 py-1.5 pointer-coarse:min-h-11 text-left text-sm transition-colors whitespace-nowrap lg:whitespace-normal cursor-pointer",
							isActive
								? "bg-foreground/[.075] font-medium text-foreground"
								: "text-foreground hover:bg-foreground/[0.06]",
							isDestructive &&
								isActive &&
								"bg-destructive/10 text-destructive",
							isDestructive &&
								!isActive &&
								"hover:bg-destructive/5 hover:text-destructive",
						)}
					>
						<Icon
							className={cn(
								"size-3.5 shrink-0",
								isActive && !isDestructive
									? "text-foreground"
									: "text-muted-foreground",
								isDestructive && "text-destructive/70",
							)}
						/>
						<div className="min-w-0">
							<div className="flex items-center gap-2">
								<span
									className={cn(
										"text-[0.8125rem]",
										isActive
											? "font-medium text-foreground"
											: "font-normal text-foreground",
										isDestructive &&
											isActive &&
											"text-destructive",
									)}
								>
									{tab.label}
								</span>
								{isConfigured && !isDestructive && (
									<span className="hidden size-1.5 rounded-full bg-emerald-500 lg:block" />
								)}
								{attentionLabel && (
									<span
										className="hidden size-1.5 rounded-full bg-highlight lg:block"
										aria-hidden="true"
									/>
								)}
							</div>
						</div>
						{attentionLabel && (
							<span className="sr-only">{attentionLabel}</span>
						)}
					</button>
				);
			})}
		</nav>
	);
}
