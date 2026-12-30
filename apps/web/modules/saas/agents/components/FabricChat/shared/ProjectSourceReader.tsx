"use client";

import { resolveContextTitle } from "@repo/database/src/project-context-presentation";
import type { Evidence } from "@saas/prompts/lib/project-evidence";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

type Props = {
	organizationId: string;
	projectId: string;
	reference: Evidence["references"][number];
};

// Saved prompts contain no private source IDs or URLs. Resolve a unique
// candidate on demand and verify the canonical body before displaying it.
async function resolveSourceId(
	{ organizationId, projectId, reference }: Props,
	client: QueryClient,
	signal: AbortSignal,
) {
	const { orpc } = await import("@shared/lib/orpc-query-utils");
	const scope = { organizationId, projectId };
	// The project picker already fetched the metadata, including synced files.
	// Use it only as a locator. A fresh authorized read still checks the body.
	const cached = client.getQueryData(
		orpc.projects.contexts.list.queryOptions({ input: scope }).queryKey,
	);
	if (cached && !cached.hasMore && cached.total === cached.contexts.length) {
		const matches = cached.contexts.filter(
			(row) =>
				row.projectId === projectId &&
				row.organizationId === organizationId &&
				!row.indexingExcluded &&
				Array.from(resolveContextTitle(row)).slice(0, 240).join("") ===
					reference.title,
		);
		if (matches.length === 1) {
			return matches[0].id;
		}
	}
	// A standalone saved chat may have no picker cache. Bound replay work
	// independently of how many repository files were indexed.
	const { orpcClient } = await import("@shared/lib/orpc-client");
	let sourceId: string | undefined;
	let offset = 0;
	let total: number | undefined;
	const limit = 50;
	const seen = new Set<string>();
	for (;;) {
		signal.throwIfAborted();
		const page = await orpcClient.projects.contexts.manifest(
			{
				...scope,
				limit,
				offset,
				includeCodeContexts: false,
			},
			{ signal },
		);
		total ??= page.total;
		if (
			page.projectId !== projectId ||
			page.organizationId !== organizationId ||
			page.pagination.offset !== offset ||
			page.total !== total ||
			total > limit * 10
		) {
			return null;
		}
		for (const source of page.sources) {
			if (seen.has(source.sourceId)) {
				return null;
			}
			seen.add(source.sourceId);
			if (
				Array.from(source.title).slice(0, 240).join("") !==
					reference.title ||
				source.indexingExcluded
			) {
				continue;
			}
			if (
				source.revision !== reference.revision &&
				source.revisionReason !== "CANONICAL_READ_REQUIRED"
			) {
				continue;
			}
			if (sourceId) {
				return null;
			}
			sourceId = source.sourceId;
		}
		if (!page.pagination.hasMore) {
			break;
		}
		if (
			page.pagination.nextOffset !== seen.size ||
			seen.size <= offset ||
			seen.size >= total
		) {
			return null;
		}
		offset = seen.size;
	}
	return seen.size === total ? sourceId : null;
}

async function readSource(
	props: Props,
	client: QueryClient,
	signal: AbortSignal,
) {
	const { organizationId, projectId, reference } = props;
	const scope = { organizationId, projectId };
	const sourceId = await resolveSourceId(props, client, signal);
	if (!sourceId || !reference.excerpt) {
		return null;
	}
	signal.throwIfAborted();
	const { orpcClient } = await import("@shared/lib/orpc-client");
	signal.throwIfAborted();
	const row = await orpcClient.contextQuality.inspect(
		{ ...scope, sourceId },
		{ signal },
	);
	if (
		row.sourceId !== sourceId ||
		row.projectId !== projectId ||
		row.organizationId !== organizationId ||
		row.indexingExcluded ||
		row.title !== reference.title ||
		row.revision !== reference.revision
	) {
		return null;
	}
	const chars = Array.from(row.content);
	const start = reference.offset ?? 0;
	if (start >= chars.length) {
		return null;
	}
	const before = chars.slice(0, start).join("");
	if (!row.content.startsWith(reference.excerpt, before.length)) {
		return null;
	}
	return {
		before,
		after: row.content.slice(before.length + reference.excerpt.length),
	};
}

export function ProjectSourceReader(props: Props) {
	const t = useTranslations("contextBrief");
	const client = useQueryClient();
	const [source, setSource] = useState<
		Awaited<ReturnType<typeof readSource>> | "loading" | "error"
	>(null);
	const highlight = useRef<HTMLElement>(null);
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);
	useEffect(() => {
		highlight.current?.scrollIntoView?.({ block: "center" });
	}, [source]);
	const expanded = source !== null && typeof source === "object";
	async function toggle() {
		if (source === "loading") {
			return;
		}
		if (expanded) {
			setSource(null);
			return;
		}
		const controller = new AbortController();
		request.current = controller;
		setSource("loading");
		const result = await readSource(props, client, controller.signal).catch(
			() => null,
		);
		if (!controller.signal.aborted) {
			setSource(result ?? "error");
		}
	}
	return (
		<>
			<button
				type="button"
				className="col-start-2 row-start-1 -my-1 -mr-1 rounded-md px-1.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 aria-disabled:opacity-60"
				onClick={toggle}
				aria-expanded={expanded}
				aria-disabled={source === "loading"}
			>
				{expanded
					? t("showExcerpt")
					: source === "loading"
						? t("openingSource")
						: t("openSource")}
			</button>
			{source === "error" && (
				<output className="col-span-full text-xs text-muted-foreground">
					{t("sourceUnavailable")}
				</output>
			)}
			<p
				className="col-span-full max-h-56 overflow-y-auto overscroll-contain whitespace-pre-wrap text-muted-foreground"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll the full source.
				tabIndex={0}
			>
				{expanded ? (
					<>
						{source.before}
						<mark
							ref={highlight}
							className="bg-amber-200/60 text-foreground"
						>
							{props.reference.excerpt}
						</mark>
						{source.after}
					</>
				) : (
					props.reference.excerpt
				)}
			</p>
		</>
	);
}
