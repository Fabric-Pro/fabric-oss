"use client";

import { CommandItem } from "@ui/components/command";
import { Loader2Icon, type LucideIcon } from "lucide-react";
import type { ComponentType, SVGProps } from "react";

export type SearchOption = {
	title: string;
	href: string;
	Icon: LucideIcon | ComponentType<SVGProps<SVGSVGElement>>;
	subtitle?: string;
	/** Matching source text, rendered as plain text. */
	snippet?: string;
	/** An action to run in place of navigating to `href`. */
	run?: () => void;
	/** The action opens a window, which takes focus instead of the trigger. */
	opensWindow?: boolean;
	/** The action changes the search itself, so search stays open. */
	keepsOpen?: boolean;
	/** A roadmap match: the project its work item is in. */
	roadmapProjectId?: string;
};

export type SearchGroup = {
	id: string;
	label: string;
	options: SearchOption[];
};

/**
 * One result: its icon, title and detail, then the page opening spinner or
 * its Cmd/Ctrl+number shortcut.
 */
export function SearchResultRow({
	groupId,
	option: { title, href, Icon, subtitle, snippet },
	shortcut,
	modifierKey,
	modifierLabel,
	pending,
	onSelect,
}: {
	groupId: string;
	option: SearchOption;
	/** Its 1-9 shortcut number, or 0 when it has none. */
	shortcut: number;
	modifierKey: string;
	modifierLabel: string;
	pending: boolean;
	onSelect: () => void;
}) {
	return (
		<CommandItem
			value={`${groupId}:${href}`}
			onSelect={onSelect}
			aria-keyshortcuts={
				shortcut ? `${modifierKey}+${shortcut}` : undefined
			}
		>
			<Icon aria-hidden="true" />
			<span className="min-w-0">
				<span className="block truncate">{title}</span>
				{subtitle && (
					<span className="block truncate text-xs text-muted-foreground">
						{subtitle}
					</span>
				)}
				{snippet && (
					<span className="line-clamp-2 text-xs text-muted-foreground">
						{snippet}
					</span>
				)}
			</span>
			{pending ? (
				<Loader2Icon
					aria-hidden="true"
					data-testid="search-pending"
					className="ml-auto text-muted-foreground motion-safe:animate-spin"
				/>
			) : shortcut ? (
				<span aria-hidden="true" className="ml-auto shrink-0">
					<kbd className="text-xs text-muted-foreground">
						{modifierLabel}
						{shortcut}
					</kbd>
				</span>
			) : null}
		</CommandItem>
	);
}
