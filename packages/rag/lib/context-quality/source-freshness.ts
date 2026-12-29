import type { Prisma } from "@repo/database";
export type BriefSync = {
	kind:
		| "repository"
		| "meeting"
		| "folder"
		| "link"
		| "connector"
		| "tickets"
		| "index";
	state:
		| "failed"
		| "paused"
		| "partial"
		| "changed"
		| "running"
		| "manual"
		| "limited"
		| "unknown"
		| "overdue"
		| "scheduled"
		| "copy";
	observedAt: Date | null;
};
export type ContextCheck = Omit<BriefSync, "kind"> & {
	sourceId: string;
	sourceUpdatedAt: Date;
	kind: BriefSync["kind"] | null;
};

// Read only clocks and fixed status codes for excerpts that passed the body
// reader. Never include credentials, connector errors, meeting ids or URLs.
export function contextChecks(
	tx: Prisma.TransactionClient,
	actor: { projectId: string; organizationId: string },
	ids: string[],
) {
	const { projectId, organizationId } = actor;
	return tx.$queryRaw<ContextCheck[]>`
		SELECT c.id AS "sourceId",c."updatedAt" AS "sourceUpdatedAt",
			CASE WHEN c."repositorySyncId" IS NOT NULL THEN 'repository'
				WHEN folder.state IS NOT NULL THEN 'folder'
				WHEN c.type='MEETING_TRANSCRIPT' THEN 'meeting'
				WHEN c.type='LINK' THEN 'link' WHEN c.type IN ('INTEGRATION','SLACK_HUDDLE_NOTES') THEN 'connector' END AS kind,
			CASE WHEN c."repositorySyncId" IS NOT NULL THEN
				CASE WHEN s.id IS NULL OR repo.id IS NULL THEN 'unknown'
					WHEN repo.status='DISCONNECTED' THEN 'paused'
					WHEN repo.status<>'ACTIVE' THEN 'failed'
					WHEN s."automaticPausedReason" IS NOT NULL THEN 'paused'
					WHEN s."failureCount">0 OR latest.status='FAILED' OR applied.status='FAILED' THEN 'failed'
					WHEN s."activeRunKey" IS NOT NULL THEN 'running'
					WHEN applied.status='PARTIAL' THEN 'partial'
					WHEN NOT s.automatic THEN 'manual'
					WHEN s."nextCheckAt" < (now() AT TIME ZONE 'UTC')-interval '10 minutes' THEN 'overdue'
					WHEN applied.id IS NULL OR s."nextCheckAt" IS NULL THEN 'unknown'
					ELSE 'scheduled' END
			WHEN folder.state IS NOT NULL THEN folder.state
			WHEN c.type='MEETING_TRANSCRIPT' THEN
				CASE WHEN tf.state IS NOT NULL THEN tf.state
					WHEN m.source='UPLOAD' THEN 'copy'
					WHEN m.source IS DISTINCT FROM 'TEAMS' THEN 'unknown'
					WHEN m."deactivatedAt" IS NOT NULL THEN 'paused'
					WHEN m."consecutiveFailures">0 THEN 'failed'
					WHEN NOT p."meetingTranscriptSyncEnabled" THEN 'manual'
					WHEN p."meetingTranscriptSyncLastRun" IS NULL THEN 'unknown'
					WHEN p."meetingTranscriptSyncLastRun" < (now() AT TIME ZONE 'UTC')-make_interval(mins=>2*COALESCE(p."meetingTranscriptSyncIntervalMin",60)) THEN 'overdue'
					ELSE 'scheduled' END
			WHEN c.type='LINK' THEN
				CASE WHEN c."urlActiveWorkflowId" IS NOT NULL THEN 'running'
					WHEN c."urlRefreshMode"='ONCE' THEN 'copy'
					-- Scheduled crawls may have no active workflow id. Allow time
					-- for the crawl, and use the calendar for monthly schedules
					-- whose stored next refresh is a 30-day estimate.
					WHEN (CASE WHEN c."urlRefreshMode"='MONTHLY' AND c."urlLastSyncedAt" IS NOT NULL
						THEN date_trunc('month',c."urlLastSyncedAt")+interval '1 month'
						ELSE c."urlNextRefreshAt" END) < (now() AT TIME ZONE 'UTC')-interval '1 hour' THEN 'overdue'
					WHEN c."urlLastSyncedAt" IS NULL OR c."urlNextRefreshAt" IS NULL THEN 'unknown'
					ELSE 'scheduled' END
			ELSE 'unknown' END AS state,
			CASE WHEN c."repositorySyncId" IS NOT NULL THEN
				CASE WHEN applied.status IN ('SUCCEEDED','PARTIAL','UNCHANGED') THEN applied."finishedAt" END
				WHEN folder.state IS NOT NULL THEN folder."lastSeenAt"
				WHEN c.type='MEETING_TRANSCRIPT' AND tf.state IS NULL THEN t."syncedAt"
				WHEN c.type='LINK' THEN c."urlLastSyncedAt" END AS "observedAt"
		FROM project_context c JOIN project p ON p.id=c."projectId"
		-- A successful folder listing need not mean that a new revision
		-- has been imported. Compare this file's versions, never a sibling's.
		LEFT JOIN LATERAL (
			SELECT f."lastSeenAt",
				CASE WHEN d."disconnectedAt" IS NOT NULL THEN 'paused'
					WHEN f.status='FAILED' OR d."problemCode" IS NOT NULL THEN 'failed'
					WHEN f."missCount">0 OR f."removalHeldAt" IS NOT NULL THEN 'unknown'
					WHEN f.status IN ('IMPORTING','REFRESHING') THEN 'running'
					WHEN f."importedVersion" <> f."latestVersion" THEN 'changed'
					WHEN f."lastSeenAt" IS NULL THEN 'unknown'
                    WHEN f."lastSeenAt" < (now() AT TIME ZONE 'UTC')-interval '1 hour' THEN 'overdue'
					WHEN f.status='IMPORTED' AND f."importedVersion"=f."latestVersion"
						AND d."lastListingComplete" THEN 'scheduled'
					ELSE 'unknown' END AS state
			FROM project_document_folder_file f JOIN project_document_folder d
				ON d.id=f."folderId" AND d."projectId"=p.id AND d."organizationId"=p."organizationId"
			WHERE f."contextId"=c.id AND f."projectId"=p.id AND f."organizationId"=p."organizationId"
			AND f."retiredAt" IS NULL
			ORDER BY f."updatedAt" DESC,f.id DESC LIMIT 1
		) folder ON true
		-- Transcript folders discover new files. A scan does not verify
		-- the contents of a previously imported transcript.
		LEFT JOIN LATERAL (
			SELECT CASE WHEN d."disconnectedAt" IS NOT NULL THEN 'paused'
					WHEN f.status='FAILED' OR d."lastSyncError" IS NOT NULL THEN 'failed'
					WHEN f.status='IMPORTED' THEN 'copy'
					ELSE 'unknown' END AS state
			FROM project_transcript_folder_file f JOIN project_transcript_folder d
				ON d.id=f."folderId" AND d."projectId"=p.id AND d."organizationId"=p."organizationId"
			WHERE c.type='MEETING_TRANSCRIPT' AND f."contextId"=c.id
			AND f."projectId"=p.id AND f."organizationId"=p."organizationId"
			ORDER BY f."updatedAt" DESC,f.id DESC LIMIT 1
		) tf ON true
		LEFT JOIN project_context_repository_sync s ON s.id=c."repositorySyncId"
			AND s."projectId"=p.id AND s."organizationId"=p."organizationId"
		LEFT JOIN project_repository_integration repo ON repo.id=s."repositoryIntegrationId"
			AND repo."projectId"=p.id
		LEFT JOIN project_context_repository_sync_run applied ON applied.id=s."lastAppliedRunId"
			AND applied."syncId"=s.id AND applied."generation"=s.generation
			AND applied."projectId"=p.id AND applied."organizationId"=p."organizationId"
		LEFT JOIN LATERAL (
			SELECT r.status FROM project_context_repository_sync_run r
			WHERE r."syncId"=s.id AND r."generation"=s.generation AND r."projectId"=p.id
			AND r."organizationId"=p."organizationId" AND r."finishedAt" IS NOT NULL
			-- A refused concurrent request is not a failed refresh.
			AND (r.error IS NULL OR r.error NOT IN ('RUN_IN_PROGRESS','SUPERSEDED','CONFIGURATION_CHANGED'))
			ORDER BY r."finishedAt" DESC, r."startedAt" DESC, r.id DESC LIMIT 1
		) latest ON true
		LEFT JOIN LATERAL (
			SELECT mt."linkedMeetingId",mt."syncedAt" FROM project_meeting_transcript mt
			WHERE c.type='MEETING_TRANSCRIPT' AND mt."contextId"=c.id
			AND mt."projectId"=p.id AND mt."organizationId"=p."organizationId"
			ORDER BY mt."syncedAt" DESC,mt.id DESC LIMIT 1
		) t ON true
		LEFT JOIN project_linked_meeting m ON m.id=t."linkedMeetingId"
			AND m."projectId"=p.id AND m."organizationId"=p."organizationId"
		WHERE c."projectId"=${projectId} AND p."organizationId"=${organizationId}
			AND c."organizationId"=p."organizationId" AND p."deletedAt" IS NULL
			AND c.id=ANY(${ids}::text[]) AND NOT c."indexingExcluded"
		LIMIT 32`;
}

// Format once on the server. The workflow receives no provider fields or
// raw errors and never reads a wall clock during replay.
const clocks = {
	repository: ["Repository sync", "Repository-Sync"],
	meeting: ["Transcript imported", "Transkript importiert"],
	link: ["Page saved", "Seite gespeichert"],
	folder: ["File last seen", "Datei zuletzt gesehen"],
	connector: ["Source sync", "Quellensynchronisierung"],
	tickets: ["Project ticket poll", "Projektweite Ticketabfrage"],
	index: ["Code indexed", "Code indexiert"],
} as const;
const warnings = {
	failed: ["Refresh failed", "Aktualisierung fehlgeschlagen"],
	paused: ["Sync paused", "Synchronisierung pausiert"],
	changed: ["File changed since import", "Datei seit Import geändert"],
	partial: ["Incomplete sync", "Unvollständige Synchronisierung"],
	overdue: ["Refresh overdue", "Aktualisierung überfällig"],
	unknown: ["Freshness unknown", "Aktualität unbekannt"],
	limited: [
		"Only final ticket states checked",
		"Nur Endstatus von Tickets geprüft",
	],
	manual: ["Manual updates", "Manuelle Aktualisierung"],
	copy: ["One-time copy", "Einmalige Kopie"],
	running: ["Refresh in progress", "Aktualisierung läuft"],
	scheduled: ["", ""],
} as const;
export function syncNote(
	sync: Partial<Omit<BriefSync, "kind">> & {
		kind?: BriefSync["kind"] | null;
	},
	language: 0 | 1,
) {
	if (!sync.kind || !sync.state) {
		return "";
	}
	const date = sync.observedAt;
	const time =
		date && Number.isFinite(date.getTime())
			? `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`
			: "";
	const state = sync.state === "scheduled" && !time ? "unknown" : sync.state;
	return [
		warnings[state][language],
		time && `${clocks[sync.kind][language]} ${time}`,
	]
		.filter(Boolean)
		.join(" · ");
}
