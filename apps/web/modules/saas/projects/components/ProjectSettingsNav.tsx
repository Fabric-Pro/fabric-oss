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
			className="flex flex-row gap-1 overflow-x-auto pb-2 lg:w-[200px] lg:shrink-0 lg:flex-col lg:overflow-x-visible lg:pb-0"
			aria-label="Settings sections"
		>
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
						onClick={() => onTabChange(tab.id)}
						className={cn(
							"group flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors whitespace-nowrap lg:whitespace-normal cursor-pointer",
							isActive
								? "bg-primary/[0.12] dark:bg-primary/[0.20] font-semibold text-primary-active"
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
								"size-4 shrink-0",
								isActive && !isDestructive
									? "text-primary"
									: "text-foreground",
								isDestructive && "text-destructive/70",
							)}
						/>
						<div className="hidden min-w-0 lg:block">
							<div className="flex items-center gap-2">
								<span
									className={cn(
										"text-[13px]",
										isActive
											? "font-semibold text-primary"
											: "font-normal text-foreground",
										isDestructive &&
											isActive &&
											"text-destructive",
									)}
								>
									{tab.label}
								</span>
								{isConfigured && !isDestructive && (
									<span className="size-1.5 rounded-full bg-emerald-500" />
								)}
								{attentionLabel && (
									<span
										className="size-1.5 rounded-full bg-highlight"
										aria-hidden="true"
									/>
								)}
							</div>
							<p
								className={cn(
									"text-xs text-muted-foreground truncate",
									isActive && "text-muted-foreground",
								)}
							>
								{tab.description}
							</p>
						</div>
						{/* Mobile: show dot inline */}
						{isConfigured && !isDestructive && (
							<span className="size-1.5 rounded-full bg-emerald-500 lg:hidden" />
						)}
						{attentionLabel && (
							<>
								<span
									className="size-1.5 rounded-full bg-highlight lg:hidden"
									aria-hidden="true"
								/>
								<span className="sr-only">
									{attentionLabel}
								</span>
							</>
						)}
					</button>
				);
			})}
		</nav>
	);
}
