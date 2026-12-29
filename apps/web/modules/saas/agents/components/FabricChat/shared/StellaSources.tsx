"use client";

import {
	readEvidenceIndex,
	SOURCE_LIMIT,
	sourceTitles,
} from "@repo/ai/lib/stella-evidence";
import { type ComponentProps, memo } from "react";
import { Sources } from "../../../../../../components/ai-elements/sources";

type Call = { name: string; status?: string; result?: unknown };
type Props = {
	sources?: ComponentProps<typeof Sources>["sources"];
	calls?: readonly Call[];
	steps?: readonly { toolCalls?: readonly Call[] }[];
};

type Coverage = {
	unavailable: boolean;
	limited: boolean;
	needsProject: boolean;
	empty: boolean;
	matched: boolean;
	companyUnknown: boolean;
	repeated: boolean;
};

function labelsFor(call: Call, coverage: Coverage): string[] {
	if (!call) {
		return [];
	}
	const discovery = call.name === "search_fabric_context";
	if (
		!discovery &&
		![
			"project_rag_query",
			"workspace_rag_query",
			"workspace_rag_summarize",
			"unified_search",
			"search_company_context",
		].includes(call.name)
	) {
		return [];
	}
	if (call.status === "error" || call.status === "failed") {
		coverage.unavailable = true;
		return [];
	}
	if (
		call.status &&
		!["success", "complete", "completed"].includes(call.status)
	) {
		return [];
	}
	let result = call.result;
	if (typeof result === "string") {
		if (!result.startsWith("{")) {
			// Only recognize the fixed result prefixes from ragToolResultText.
			if (
				!discovery &&
				(call.name === "project_rag_query" ||
					call.name === "workspace_rag_query" ||
					call.name === "workspace_rag_summarize")
			) {
				if (
					result.startsWith(
						"No workspace documents are available.",
					) ||
					result.startsWith(
						"No project is attached to this conversation.",
					)
				) {
					coverage.unavailable = true;
				}
				if (
					/^The (project|workspace) search was unavailable\./.test(
						result,
					)
				) {
					coverage.unavailable = true;
				}
				if (
					/^No relevant content found in (project contexts|workspace documents) for query:/.test(
						result,
					)
				) {
					coverage.empty = true;
				}
			}
			return discovery ? [] : readEvidenceIndex(result);
		}
		try {
			result = JSON.parse(result);
		} catch {
			return [];
		}
	}
	if (!result || typeof result !== "object") {
		return [];
	}
	if (
		("unavailable" in result && result.unavailable === true) ||
		("error" in result && result.error)
	) {
		coverage.unavailable = true;
		return [];
	}
	if (discovery) {
		if (!("evidence" in result) || typeof result.evidence !== "string") {
			return [];
		}
		const opening =
			'<retrieved_context source="documents" trust="untrusted">\n';
		if (!result.evidence.startsWith(opening)) {
			return [];
		}
		if (
			"coverage" in result &&
			result.coverage &&
			typeof result.coverage === "object"
		) {
			const info = result.coverage as Record<string, unknown>;
			coverage.unavailable ||= info.unavailable === true;
			coverage.limited ||= info.limited === true;
			coverage.needsProject ||= info.outcome === "needs_project";
			coverage.empty ||= info.outcome === "no_matches";
			coverage.matched ||= info.outcome === "matches";
			coverage.repeated ||=
				info.outcome === "matches" &&
				info.passes === 2 &&
				info.comparison === "same_sources";
		}
		return readEvidenceIndex(result.evidence.slice(opening.length));
	}
	// Compact planned steps may retain both usable sources and a gap.
	const summary = result as Record<string, unknown>;
	if (
		(Array.isArray(summary.unavailableSources) &&
			summary.unavailableSources.length) ||
		summary.message === "No project attached" ||
		summary.message === "No workspaces configured" ||
		(call.name === "search_company_context" &&
			typeof summary.notice === "string" &&
			summary.notice.trim())
	) {
		coverage.unavailable = true;
	}
	if (
		summary.chunkCount === 0 ||
		summary.contextCount === 0 ||
		summary.totalResults === 0 ||
		(call.name === "workspace_rag_summarize" &&
			summary.documentsProcessed === 0 &&
			summary.chunkCount === undefined)
	) {
		coverage.empty = true;
	}
	// Company search deliberately returns the same empty shape for no hits,
	// skipped searches and permission changes. Never imply a successful check.
	if (
		call.name === "search_company_context" &&
		Array.isArray(summary.sources) &&
		!summary.sources.length
	) {
		coverage.companyUnknown = true;
	}
	if ("response" in result && typeof result.response === "string") {
		return readEvidenceIndex(result.response);
	}
	// Planned steps retain structured source summaries instead of the full text.
	return "sources" in result ? sourceTitles(result.sources) : [];
}

// Only Fabric retrieval results can contribute labels. Never interpret a model
// citation, an MCP result, or text within a passage as a source or a URL.
export const StellaSources = memo(function StellaSources({
	sources,
	calls,
	steps,
}: Props) {
	const coverage: Coverage = {
		unavailable: false,
		limited: false,
		empty: false,
		matched: false,
		companyUnknown: false,
		repeated: false,
		needsProject: false,
	};
	const entries = (sources ?? []).slice(0, SOURCE_LIMIT);
	const known = new Set(entries.map((source) => source.title));
	function collect(group?: readonly Call[]) {
		for (const call of group ?? []) {
			// A later step can still report a gap after the title list is full.
			for (const title of labelsFor(call, coverage)) {
				if (entries.length >= SOURCE_LIMIT) {
					break;
				}
				if (known.has(title)) {
					continue;
				}
				known.add(title);
				entries.push({
					id: `evidence:${title}`,
					title,
					type: "document",
				});
			}
		}
	}
	collect(calls);
	for (const step of steps ?? []) {
		collect(step?.toolCalls);
	}
	const note = coverage.unavailable
		? "Some sources couldn’t be checked."
		: coverage.needsProject && !entries.length && !coverage.matched
			? "Open the project or use its full name to narrow the search."
			: coverage.limited
				? "Only part of the available context was checked."
				: coverage.companyUnknown
					? "Company search returned no sources."
					: coverage.repeated && entries.length
						? "The second search found no additional sources."
						: coverage.empty && !entries.length && !coverage.matched
							? "No matching passages found in the sources checked."
							: null;
	if (!note && !entries.length) {
		return null;
	}
	return (
		<div className="mt-3 min-w-0 space-y-1 [overflow-wrap:anywhere]">
			{entries.length > 0 && <Sources sources={entries} />}
			{note && <p className="text-muted-foreground text-xs">{note}</p>}
		</div>
	);
});
