"use client";

/**
 * What every level of the document-folder picker is built from: the browse
 * read as the caller, the loading line, and the row that opens a level.
 */

import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, type FolderIcon, Loader2Icon } from "lucide-react";
import type { DocumentFolderSource } from "../use-document-folders";

export type Scope = { projectId: string; organizationId: string | null };

export function useBrowse(
	scope: Scope,
	level:
		| { kind: "roots" }
		| { kind: "sites"; search: string }
		| { kind: "drives"; siteId: string }
		| { kind: "folders"; driveId?: string; itemId?: string },
	{
		enabled = true,
		source = "microsoft",
	}: { enabled?: boolean; source?: DocumentFolderSource } = {},
) {
	return useQuery({
		...orpc.projects.documentFolders.browse.queryOptions({
			// A Microsoft browse sends no provider, as before Google Drive.
			input: {
				...scope,
				...(source !== "microsoft" ? { provider: source } : {}),
				level,
			},
		}),
		enabled,
		retry: false,
	});
}

export function Loading({ children }: { children: string }) {
	return (
		<p className="flex items-center gap-2 text-muted-foreground text-sm">
			<Loader2Icon
				aria-hidden="true"
				className="size-4 motion-safe:animate-spin"
			/>
			{children}
		</p>
	);
}

/** One row that opens the next level. Its name is its label alone. */
export function OpenRow({
	icon: Icon,
	label,
	onOpen,
}: {
	icon: typeof FolderIcon;
	label: string;
	onOpen: () => void;
}) {
	return (
		<li>
			<button
				type="button"
				onClick={onOpen}
				className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
			>
				<Icon
					aria-hidden="true"
					className="size-4 shrink-0 text-muted-foreground"
				/>
				<span className="min-w-0 grow truncate">{label}</span>
				<ChevronRightIcon
					aria-hidden="true"
					className="size-4 shrink-0 text-muted-foreground"
				/>
			</button>
		</li>
	);
}
