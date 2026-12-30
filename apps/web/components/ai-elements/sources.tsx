"use client";

import { Button } from "@ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@ui/components/collapsible";
import { cn } from "@ui/lib";
import { ExternalLinkIcon, FileTextIcon, LinkIcon } from "lucide-react";
import * as React from "react";

interface Source {
	id: string;
	title: string;
	url?: string;
	type?: "document" | "web" | "code" | "other";
	excerpt?: string;
	metadata?: Record<string, any>;
}

interface SourcesProps extends React.HTMLAttributes<HTMLDivElement> {
	sources: Source[];
	defaultOpen?: boolean;
	showNames?: boolean;
}

export function Sources({
	sources,
	defaultOpen = false,
	showNames = false,
	className,
	...props
}: SourcesProps) {
	const [isOpen, setIsOpen] = React.useState(defaultOpen);

	if (!sources || sources.length === 0) {
		return null;
	}

	return (
		<Collapsible
			open={isOpen}
			onOpenChange={setIsOpen}
			className={cn("w-full", className)}
			{...props}
		>
			<CollapsibleTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className="h-auto max-w-full gap-1.5 px-2 py-1 font-medium text-muted-foreground text-sm"
				>
					<span className="flex shrink-0 items-center gap-2">
						<FileTextIcon className="size-4" />
						Sources ({sources.length})
					</span>
					{showNames && !isOpen && (
						<span className="min-w-0 truncate text-xs font-normal">
							{sources
								.slice(0, 2)
								.map((s) => s.title)
								.join(" · ")}
							{sources.length > 2 ? " …" : ""}
						</span>
					)}
					<svg
						className={cn(
							"size-4 shrink-0 transition-transform",
							isOpen && "rotate-180",
						)}
						fill="none"
						viewBox="0 0 24 24"
						stroke="currentColor"
					>
						<title>
							{isOpen ? "Collapse sources" : "Expand sources"}
						</title>
						<path
							strokeLinecap="round"
							strokeLinejoin="round"
							strokeWidth={2}
							d="M19 9l-7 7-7-7"
						/>
					</svg>
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="mt-1 border-y border-border">
				<ul className="m-0 list-none divide-y divide-border p-0">
					{sources.map((source, index) => (
						<SourceItem
							key={source.id}
							source={source}
							number={showNames ? index + 1 : undefined}
						/>
					))}
				</ul>
			</CollapsibleContent>
		</Collapsible>
	);
}

interface SourceItemProps {
	source: Source;
	number?: number;
}

function SourceItem({ source, number }: SourceItemProps) {
	const Icon = source.type === "web" ? LinkIcon : FileTextIcon;

	return (
		<li className="grid grid-cols-[1rem_minmax(0,1fr)_1.5rem] items-start gap-2 px-2 py-2">
			<Icon
				aria-hidden="true"
				className="mt-1 size-4 text-muted-foreground"
			/>
			<div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
				<span className="block font-medium text-sm leading-6">
					{source.title}
				</span>
				{source.excerpt && (
					<p
						className={cn(
							"text-xs leading-5 text-muted-foreground",
							number ? "whitespace-pre-wrap" : "line-clamp-2",
						)}
					>
						{source.excerpt}
					</p>
				)}
				{source.metadata && Object.keys(source.metadata).length > 0 && (
					<div className="flex flex-wrap gap-1 mt-1">
						{Object.entries(source.metadata)
							.slice(0, 3)
							.map(([key, value]) => (
								<span
									key={key}
									className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-muted text-muted-foreground"
								>
									{key}: {String(value)}
								</span>
							))}
					</div>
				)}
			</div>
			{source.url && (
				<a
					aria-label={`Open ${source.title} in a new tab`}
					href={source.url}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
					onClick={(e) => e.stopPropagation()}
				>
					<ExternalLinkIcon className="size-3.5" />
				</a>
			)}
		</li>
	);
}
