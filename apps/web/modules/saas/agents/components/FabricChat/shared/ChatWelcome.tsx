"use client";

import {
	promptStarters,
	recentChatLabel,
} from "@saas/prompts/lib/prompt-starters";

import { Button } from "@ui/components/button";
import { cn } from "@ui/lib";
import {
	ArrowRight,
	Bug,
	ClipboardCheck,
	ClipboardList,
	FileCheck,
	FileText,
	GraduationCap,
	History,
	ListTodo,
	MessagesSquare,
	Network,
	Search,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import type { ExampleCategory, QuickSuggestion } from "./types";

interface ChatWelcomeResume {
	/** Conversation title; falls back to "Untitled conversation". */
	title: string | null;
	/** Human-readable recency, e.g. "Last active 6 hours ago". */
	lastActiveLabel: string;
	onResume: () => void;
}

export interface ChatWelcomeProps {
	/** Main title text */
	title?: string;
	/** Subtitle/description */
	subtitle?: string;
	/** Starters listed under the composer */
	suggestions?: QuickSuggestion[];
	/** Example categories with longer prompts */
	categories?: ExampleCategory[];
	/** Callback when user clicks a suggestion */
	onSuggestionClick: (message: string) => void;
	/** The composer, rendered under the heading (Advisor landing). */
	composer?: ReactNode;
	drafting?: boolean;
	/** The most recent conversation, tucked under the composer. */
	resume?: ChatWelcomeResume | null;
	/** Additional tips to show at bottom */
	tips?: Array<{ icon?: ReactNode; text: ReactNode }>;
	className?: string;
}

const starterIcons = {
	challenge: MessagesSquare,
	meeting: ClipboardList,
	brief: FileText,
	tickets: ListTodo,
	diagnose: Bug,
	tutor: GraduationCap,
	discovery: Search,
	prd: FileCheck,
	design: Network,
	release: ClipboardCheck,
};

export const chatStarters: QuickSuggestion[] = promptStarters.map(
	({ id, name, description, content }) => {
		const Icon = starterIcons[id];
		return {
			label: name,
			description,
			value: content,
			icon: <Icon aria-hidden />,
		};
	},
);

function ResumeLink({ resume }: { resume: ChatWelcomeResume }) {
	return (
		<button
			type="button"
			onClick={resume.onResume}
			className="group flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
		>
			<History className="size-4 shrink-0" />
			<span className="min-w-0 truncate text-foreground">
				{recentChatLabel(resume.title)}
			</span>
			<span className="hidden shrink-0 text-xs font-normal sm:inline">
				{resume.lastActiveLabel}
			</span>
			<span className="ml-auto flex shrink-0 items-center gap-1 text-xs">
				Resume
				<ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
			</span>
		</button>
	);
}

export function ChatWelcome({
	title = "What can I help you build?",
	subtitle,
	suggestions = chatStarters,
	categories = [],
	onSuggestionClick,
	composer,
	drafting = false,
	resume,
	tips,
	className,
}: ChatWelcomeProps) {
	const flat = categories.length === 0;
	const [expanded, setExpanded] = useState(false);
	const canExpand = suggestions === chatStarters && suggestions.length > 3;
	const visible =
		canExpand && !expanded ? suggestions.slice(0, 3) : suggestions;
	const resolvedSubtitle =
		subtitle === undefined
			? "Research and analyze your workspace with AI agents"
			: subtitle;

	return (
		<div
			className={cn(
				"flex-1 min-h-0 flex flex-col items-center justify-start overflow-y-auto overflow-x-hidden px-4 py-8 sm:px-6",
				className,
			)}
		>
			<div
				className={cn(
					"w-full min-w-0 shrink-0 flex flex-col items-center my-auto",
					flat ? "max-w-2xl" : "max-w-2xl space-y-6",
					canExpand &&
						composer &&
						(resume
							? "min-h-96 sm:min-h-80"
							: "min-h-80 sm:min-h-64"),
				)}
			>
				{/* Stella welcome */}
				<div className="w-full px-0 text-center">
					<h1
						className={cn(
							"text-balance text-foreground",
							flat
								? "advisor-title"
								: "text-2xl font-semibold leading-8 tracking-[-0.015em]",
						)}
					>
						{title}
					</h1>
					{resolvedSubtitle && (
						<p className="mx-auto mt-1.5 max-w-xl text-sm leading-5 text-muted-foreground">
							{resolvedSubtitle}
						</p>
					)}
				</div>

				{composer && (
					<div className="relative mt-5 w-full">{composer}</div>
				)}

				{!drafting && suggestions.length > 0 && (
					<ul
						className={cn(
							"mt-4 w-full",
							canExpand && !expanded
								? "flex flex-wrap items-center justify-center gap-x-2 gap-y-1"
								: "divide-y divide-border border-b border-border",
						)}
					>
						{visible.map((suggestion) => (
							<li key={suggestion.value} className="min-w-0">
								<button
									type="button"
									onClick={() =>
										onSuggestionClick(suggestion.value)
									}
									className="flex min-w-0 w-full items-start gap-2 rounded-md px-2 py-2 text-left text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
								>
									{suggestion.icon && (
										<span
											className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4"
											style={
												suggestion.color
													? {
															color: suggestion.color,
														}
													: undefined
											}
										>
											{suggestion.icon}
										</span>
									)}
									<span className="min-w-0 whitespace-normal break-words">
										<span className="font-medium text-foreground">
											{suggestion.label}
										</span>
										{canExpand &&
										!expanded ? null : suggestion.description ? (
											<>
												{" "}
												&mdash;{" "}
												<span className="whitespace-normal break-words text-muted-foreground">
													{suggestion.description}
												</span>
											</>
										) : suggestion.value !==
											suggestion.label ? (
											<>
												{" "}
												&mdash;{" "}
												<span className="whitespace-normal break-words text-muted-foreground">
													{suggestion.value}
												</span>
											</>
										) : null}
									</span>
								</button>
							</li>
						))}
					</ul>
				)}

				{!drafting && canExpand && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="mt-1 text-xs text-muted-foreground"
						aria-expanded={expanded}
						onClick={() => setExpanded(!expanded)}
					>
						{expanded ? "Show fewer prompts" : "More prompts"}
					</Button>
				)}

				{!drafting && resume && (
					<div className="mt-5 w-full border-t pt-2">
						<ResumeLink resume={resume} />
					</div>
				)}
				{/* Example Categories */}
				{categories.length > 0 && (
					<div className="space-y-4">
						<h2 className="text-sm font-medium text-muted-foreground text-center">
							Or explore these examples
						</h2>
						<div className="grid sm:grid-cols-2 gap-3 sm:gap-4">
							{categories.map((category) => (
								<div
									key={category.title}
									className="rounded-md border bg-card/50 p-3 sm:p-4 space-y-3 hover:bg-card hover:shadow-sm transition-all overflow-hidden"
								>
									<div className="flex items-center gap-2">
										<div
											className={cn(
												"h-9 w-9 rounded-md flex items-center justify-center",
												category.bgColor,
											)}
										>
											<category.icon
												className={cn(
													"h-5 w-5",
													category.color,
												)}
											/>
										</div>
										<span className="font-medium">
											{category.title}
										</span>
									</div>
									<div className="space-y-1">
										{category.examples.map(
											(example, idx) => (
												<button
													key={`${category.title}-example-${idx}`}
													type="button"
													onClick={() =>
														onSuggestionClick(
															example,
														)
													}
													className={cn(
														"w-full text-left text-sm text-muted-foreground p-2.5 rounded-md group",
														"hover:bg-muted hover:text-foreground transition-all",
													)}
												>
													<span className="flex items-center gap-2">
														{example}
														<ArrowRight className="h-3 w-3 opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all shrink-0" />
													</span>
												</button>
											),
										)}
									</div>
								</div>
							))}
						</div>
					</div>
				)}

				{/* Tips */}
				{tips && tips.length > 0 && (
					<div className="mt-8 space-y-2 py-4 text-center">
						{tips.map((tip, idx) => (
							<p
								key={`tip-${idx}`}
								className="mx-auto flex max-w-2xl items-center justify-center gap-1.5 text-sm text-muted-foreground"
							>
								{tip.icon}
								<span>{tip.text}</span>
							</p>
						))}
					</div>
				)}
			</div>
		</div>
	);
}
