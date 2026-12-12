"use client";

/**
 * The evidence of an Overview recommendation (Fizzy #2188), as the server
 * resolved it for this reviewer:
 *
 *  - `open`: the source's name, linked to it where the app has a page for it
 *    (a web link or meeting transcript, a generated document, a roadmap item
 *    or synced record); an uploaded file, pasted text, huddle notes or code
 *    have no page, so they show their name or path only;
 *  - `restricted`: the kind of source alone, with no name and no link — the
 *    reviewer may not open it, so nothing about it is shown;
 *  - `unavailable`: the source is gone.
 */

import type { OverviewRecommendationView } from "@repo/api/modules/projects/lib/overview/view-schema";
import type { OverviewEvidenceKind } from "@repo/utils/project-overview";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { hasContextDetailPage } from "@saas/projects/lib/context-detail-page";
import { Badge } from "@ui/components/badge";
import { useTranslations } from "next-intl";

type Evidence = OverviewRecommendationView["evidence"][number];

/** The project page segment of each kind that has one. */
const EVIDENCE_ROUTE: Partial<Record<OverviewEvidenceKind, string>> = {
	CONTEXT_SOURCE: "contexts",
	TRANSCRIPT: "contexts",
	GENERATED_DOCUMENT: "documents",
	ROADMAP_ITEM: "stories",
	PM_RECORD: "stories",
};

/** The page segment of open evidence, or null when no page shows it. */
function evidenceRoute(
	evidence: Extract<Evidence, { access: "open" }>,
): string | null {
	const segment = EVIDENCE_ROUTE[evidence.kind];
	if (!segment) {
		return null;
	}
	// A context's page depends on its type: most types have none.
	if (segment === "contexts" && !hasContextDetailPage(evidence.contextType)) {
		return null;
	}
	return segment;
}

function EvidenceChip({
	evidence,
	projectId,
	basePath,
}: {
	evidence: Evidence;
	projectId: string;
	basePath: string;
}) {
	const t = useTranslations("projects.overviewRefresh.review.evidence");
	const category = t(`kinds.${evidence.kind}`);
	if (evidence.access === "restricted") {
		return (
			<Badge variant="outline" data-evidence-access="restricted">
				{category}
			</Badge>
		);
	}
	if (evidence.access === "unavailable") {
		return (
			<Badge
				variant="outline"
				className="text-muted-foreground"
				data-evidence-access="unavailable"
			>
				{t("unavailable")}
			</Badge>
		);
	}
	const segment = evidenceRoute(evidence);
	const text = t("open", { category, label: evidence.label });
	if (!segment) {
		return (
			<Badge variant="outline" data-evidence-access="open">
				<span className="max-w-64 truncate">{text}</span>
			</Badge>
		);
	}
	return (
		<Badge variant="outline" asChild data-evidence-access="open">
			<a
				href={`${basePath}/projects/${projectId}/${segment}/${encodeURIComponent(evidence.sourceId)}`}
			>
				<span className="max-w-64 truncate">{text}</span>
			</a>
		</Badge>
	);
}

export function OverviewEvidenceChips({
	evidence,
	projectId,
}: {
	evidence: readonly Evidence[];
	projectId: string;
}) {
	const t = useTranslations("projects.overviewRefresh.review.evidence");
	const { basePath } = useOrganizationContext();
	if (evidence.length === 0) {
		return null;
	}
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			<span className="text-xs text-muted-foreground">{t("label")}</span>
			<ul className="flex flex-wrap items-center gap-1.5">
				{evidence.map((entry, index) => (
					<li
						// Restricted entries carry no id; the position keeps them apart.
						key={`${entry.kind}-${index}`}
						className="flex"
					>
						<EvidenceChip
							evidence={entry}
							projectId={projectId}
							basePath={basePath}
						/>
					</li>
				))}
			</ul>
		</div>
	);
}
