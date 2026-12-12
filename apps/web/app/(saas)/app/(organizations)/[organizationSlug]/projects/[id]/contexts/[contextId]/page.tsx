/**
 * Project Context content-viewer page (organization context).
 *
 * Server component: resolves session + params + the active organization from
 * the slug, checks project reach, fetches the project-scoped context row, then branches
 * on `row.type`:
 *  - LINK              → `UrlSourcePageView` (re-fetched via `getUrlSourceContext`).
 *  - MEETING_TRANSCRIPT → `MeetingTranscriptPageView` (read-only transcript reader).
 *  - anything else      → redirect back to the project's contexts list.
 *
 * Missing project reach or a context outside the project returns not found.
 */

import {
	parlumeTranscriptNotice,
	resolveParlumeTranscriptAccess,
} from "@repo/api/modules/projects/lib/parlume-transcript-access";
import {
	getContextById,
	getUrlSourceContext,
	hasProjectAccess,
} from "@repo/database";
import { getActiveOrganization, getSession } from "@saas/auth/lib/server";
import { MeetingTranscriptPageView } from "@saas/projects/components/MeetingTranscriptPageView";
import { UrlSourcePageView } from "@saas/projects/components/UrlSourcePageView";
import { hasContextDetailPage } from "@saas/projects/lib/context-detail-page";
import { TopRightControls } from "@saas/shared/components/TopRightControls";
import { notFound, redirect } from "next/navigation";

type Props = {
	params: Promise<{
		organizationSlug: string;
		id: string;
		contextId: string;
	}>;
	searchParams: Promise<{ back?: string }>;
};

export default async function OrganizationContextViewerPage({
	params,
	searchParams,
}: Props) {
	const session = await getSession();
	if (!session) {
		redirect("/auth/login");
	}

	const { organizationSlug, id: projectId, contextId } = await params;
	const { back } = await searchParams;

	const organization = await getActiveOrganization(organizationSlug);
	if (!organization) {
		redirect("/app");
	}

	// A `?back=meeting-digest` deep link (the digest's "Open full transcript"
	// link) returns to the digest; everything else to the Context tab.
	const backTab = back === "meeting-digest" ? "meeting-digest" : "context";
	const backHref = `/app/${organizationSlug}/projects/${projectId}?tab=${backTab}`;

	if (!(await hasProjectAccess(projectId, session.user.id))) {
		notFound();
	}

	const context = await getContextById(contextId, projectId, {
		userId: session.user.id,
		organizationId: organization.id,
	});

	if (!context || context.projectId !== projectId) {
		notFound();
	}

	// The types this page shows; Overview evidence links by the same rule.
	if (!hasContextDetailPage(context.type)) {
		redirect(backHref);
	}

	if (context.type === "MEETING_TRANSCRIPT") {
		const metadata =
			(context.metadata as Record<string, unknown> | null) ?? {};
		const meetingSubject =
			typeof metadata.meetingSubject === "string"
				? metadata.meetingSubject
				: null;
		const meetingDate =
			typeof metadata.meetingDate === "string"
				? metadata.meetingDate
				: null;
		const speakerNames = Array.isArray(metadata.speakerNames)
			? metadata.speakerNames.filter(
					(name): name is string => typeof name === "string",
				)
			: [];
		const wasSummarized = metadata.wasSummarized === true;
		// Only the people in a Parlume meeting read what it said.
		const parlume = await resolveParlumeTranscriptAccess({
			projectId,
			userId: session.user.id,
			contextId: context.id,
		});

		return (
			<>
				<TopRightControls />
				<MeetingTranscriptPageView
					transcript={{
						id: context.id,
						projectId: context.projectId,
						projectName: context.project?.name ?? "Project",
						meetingSubject,
						meetingDate,
						speakerNames,
						wasSummarized,
						content:
							parlume === "withheld"
								? ""
								: (context.content ?? ""),
						withheldReason: parlumeTranscriptNotice(parlume),
						syncedAt: context.createdAt.toISOString(),
					}}
					backHref={backHref}
				/>
			</>
		);
	}

	if (context.type !== "LINK") {
		redirect(backHref);
	}

	const row = await getUrlSourceContext({
		contextId,
		projectId,
		userId: session.user.id,
		organizationId: organization.id,
	});

	if (!row) {
		notFound();
	}

	if (row.type !== "LINK" || !row.sourceUrl) {
		redirect(backHref);
	}

	const metadata = (row.metadata as Record<string, unknown> | null) ?? {};
	const scraperProvider =
		typeof metadata.scraperProvider === "string"
			? metadata.scraperProvider
			: null;

	return (
		<>
			<TopRightControls />
			<UrlSourcePageView
				context={{
					id: row.id,
					projectId: row.projectId,
					projectName: row.project?.name ?? "Project",
					sourceUrl: row.sourceUrl,
					sourceTitle: row.sourceTitle ?? null,
					urlScope: row.urlScope ?? null,
					urlMaxPages: row.urlMaxPages ?? null,
					urlRefreshMode: row.urlRefreshMode ?? null,
					knowledgeBaseSourceCategory:
						row.knowledgeBaseSourceCategory ?? null,
					knowledgeBaseSourceCategoryOther:
						row.knowledgeBaseSourceCategoryOther ?? null,
					urlLastSyncedAt: row.urlLastSyncedAt
						? row.urlLastSyncedAt.toISOString()
						: null,
					urlNextRefreshAt: row.urlNextRefreshAt
						? row.urlNextRefreshAt.toISOString()
						: null,
					extractionStatus: row.extractionStatus ?? null,
					extractionError: row.extractionError ?? null,
					content: row.content ?? "",
					createdAt: row.createdAt.toISOString(),
					updatedAt: row.updatedAt.toISOString(),
					scraperProvider,
					totalCount: row._count?.urlPages ?? 0,
					indexedCount: row.completedCount ?? 0,
					failedCount: row.failedCount ?? 0,
					pendingCount: row.pendingCount ?? 0,
				}}
				backHref={backHref}
			/>
		</>
	);
}
