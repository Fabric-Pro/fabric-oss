import type { Prisma } from "@repo/database";
import { Permissions } from "@repo/permissions";
import { expect, it, vi } from "vitest";
import { readProjectBriefUpdates } from "../project-brief-updates";

const fixture = vi.hoisted(() => ({ mode: "default" }));

vi.mock("@repo/database", () => ({
	db: { member: { findFirst: async () => ({ id: "member" }) } },
	hasProjectAccess: async () => true,
	isProjectSoftDeleted: async () => false,
}));
vi.mock("../../../../lib/effective-project-permissions", () => ({
	resolveEffectiveProjectPermissions: async () => ({
		organizationId: "example-org",
		source: "project-member",
		permissions: [
			Permissions.CONTEXT_READ,
			Permissions.DOCUMENT_READ,
			Permissions.STORY_READ,
			Permissions.REPOSITORY_READ,
		],
	}),
}));

// Execute the real transaction helper and reader SQL. A temporary project is
// visible only when transaction-local settings match, even on a superuser
// connection. This checks propagation, not the deployed policy definitions.
vi.mock("@repo/database/src/tenant-db", async (importOriginal) => {
	const { withRLSContext } =
		await importOriginal<typeof import("@repo/database/src/tenant-db")>();
	return {
		withRLSContext: async (
			_client: unknown,
			read: (tx: Prisma.TransactionClient) => Promise<unknown>,
		) => {
			const { db } = await import("@repo/database/prisma/client");
			return withRLSContext(db, async (tx) => {
				await tx.$executeRaw`CREATE TEMP TABLE project ON COMMIT DROP AS
					SELECT 'example-project' AS id, 'example-org' AS "organizationId", 'DRAFT' AS status, false AS "initiativesEnabled", NULL::timestamp AS "deletedAt",
						'example-server' AS "projectManagementMcpServerId", 'example-team' AS "projectManagementContainerId",
						true AS "pmStatusSyncEnabled", true AS "adoStatePollActive", now()-interval '3 hours' AS "lastAdoStatePollAt",
						true AS "meetingTranscriptSyncEnabled", 60 AS "meetingTranscriptSyncIntervalMin", now() AS "meetingTranscriptSyncLastRun"
					WHERE current_setting('app.tenant_type', true) = 'organization'
					AND current_setting('app.tenant_id', true) = 'example-org'
					AND current_setting('app.user_id', true) = 'example-user'`;
				await tx.$executeRaw`CREATE TEMP TABLE project_document ON COMMIT DROP AS
					SELECT project.id AS "projectId", "organizationId", doc.*, true AS "isActive", 'COMPLETE' AS status,
						NULL::text AS "sourceContextId", now() AS "updatedAt"
					FROM pg_temp.project CROSS JOIN (VALUES ('a','Guide','Approved'),('b','Empty','  ')) doc(id,title,content)`;
				await tx.$executeRaw`CREATE TEMP TABLE project_story_status ON COMMIT DROP AS
					SELECT 'example-project' AS "projectId", 'review' AS id, 'In review' AS name`;
				await tx.$executeRaw`CREATE TEMP TABLE user_story ON COMMIT DROP AS
					SELECT 'example-project' AS "projectId", 'review' AS "statusId", 'synced' AS "externalId", 'example-server' AS "externalMcpServerId",
						'Review guide' AS title, NULL::text AS "mergedIntoStoryId", now() - interval '5 days' AS "createdAt",
						now() AS "updatedAt", t.* FROM (VALUES
							('a','US-10','FEATURE','PLACEHOLDER',false,now() - interval '1 day'),
							('b','US-11','FEATURE','PLACEHOLDER',false,NULL),
							('c','US-12','INITIATIVE','PLACEHOLDER',false,now()),
							('d','US-13','FEATURE','CLOSED',true,now()),
							('e','US-14','FEATURE','DECLINED',false,now())
						) t(id,identifier,kind,"draftingStage","pmAutoHidden","lastEditedAt")`;
				await tx.$executeRaw`CREATE TEMP TABLE project_repository_integration ON COMMIT DROP AS
					SELECT 'example-project' AS "projectId", 'repo' AS id, 'example-app' AS "repositoryName",
						true AS "includedInCodeSearch", 'ACTIVE' AS status, 'main' AS "defaultBranch"`;
				await tx.$executeRaw`CREATE TEMP TABLE project_rag_settings ON COMMIT DROP AS
					SELECT 'config' AS id, 'example-project' AS "projectId", 'example-org' AS "organizationId",
						'RAG' AS "codeSearchMode", 'DAILY' AS "codeIndexRefreshInterval"`;
				await tx.$executeRaw`CREATE TEMP TABLE project_code_index ON COMMIT DROP AS
					SELECT 'example-project' AS "projectId", 'example-org' AS "organizationId", 'repo' AS "repositoryIntegrationId",
						'a' AS id, 'aabbccdd11223344' AS "commitSha", 'release' AS branch, 'READY' AS status, now()-interval '2 days' AS "indexedAt",
						now() AS "lastRefreshCheckAt", now()+interval '1 day' AS "nextRefreshCheckAt", 'private failure' AS "lastRefreshError"`;
				// Use the installed schema's column types, including the real enums.
				await tx.$executeRaw`CREATE TEMP TABLE project_context ON COMMIT DROP AS SELECT * FROM public.project_context WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_context_repository_sync ON COMMIT DROP AS SELECT * FROM public.project_context_repository_sync WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_context_repository_sync_run ON COMMIT DROP AS SELECT * FROM public.project_context_repository_sync_run WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_linked_meeting ON COMMIT DROP AS SELECT * FROM public.project_linked_meeting WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_meeting_transcript ON COMMIT DROP AS SELECT * FROM public.project_meeting_transcript WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_document_folder ON COMMIT DROP AS SELECT * FROM public.project_document_folder WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_document_folder_file ON COMMIT DROP AS SELECT * FROM public.project_document_folder_file WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_transcript_folder ON COMMIT DROP AS SELECT * FROM public.project_transcript_folder WITH NO DATA`;
				await tx.$executeRaw`CREATE TEMP TABLE project_transcript_folder_file ON COMMIT DROP AS SELECT * FROM public.project_transcript_folder_file WITH NO DATA`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_context (id,"projectId","organizationId",type,"repositorySyncId","indexingExcluded","urlNextRefreshAt") VALUES
					('notes','example-project','example-org','MEETING_TRANSCRIPT',null,false,null),
					('guide','example-project','example-org','TEXT','repo-sync',false,null),
					('page','example-project','example-org','LINK',null,false,now()-interval '1 day'),
					('file','example-project','example-org','TEXT',null,false,null),
('old-file','example-project','example-org','TEXT',null,false,null),
					('foreign-folder','example-project','example-org','TEXT',null,false,null),
					('recording','example-project','example-org','MEETING_TRANSCRIPT',null,false,null),
					('other','example-project','other-org','LINK',null,false,null),
					('excluded','example-project','example-org','LINK',null,true,null)`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_context_repository_sync (id,"projectId","organizationId","repositoryIntegrationId",generation,automatic,"lastAppliedRunId","nextCheckAt")
					VALUES ('repo-sync','example-project','example-org','repo',1,true,'run-1',now())`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_context_repository_sync_run (id,"syncId","projectId","organizationId",generation,status,"startedAt","finishedAt")
					VALUES ('run-1','repo-sync','example-project','example-org',1,'FAILED',now(),now())`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_meeting_transcript (id,"linkedMeetingId","contextId","projectId","organizationId","syncedAt")
					VALUES ('transcript','meeting','notes','example-project','example-org',now()-interval '3 days')`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_linked_meeting (id,"projectId","organizationId",source,"consecutiveFailures")
					VALUES ('meeting','example-project','example-org','TEAMS',2)`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_document_folder (id,"projectId","organizationId","lastListingComplete","lastReadAt")
					VALUES ('folder','example-project','example-org',true,now()), ('other','example-project','other-org',true,now())`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_document_folder_file (id,"folderId","projectId","organizationId","contextId",status,"importedVersion","latestVersion","lastSeenAt")
					VALUES ('a','folder','example-project','example-org','file','IMPORTED','v1','v2',now()),
('old','folder','example-project','example-org','old-file','IMPORTED','v1','v1',now()-interval '2 hours'),
						('b','other','example-project','example-org','foreign-folder','IMPORTED','v1','v2',now())`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_transcript_folder (id,"projectId","organizationId","lastSyncAt","lastSyncError")
					VALUES ('transcripts','example-project','example-org',now(),'private failure')`;
				await tx.$executeRaw`INSERT INTO pg_temp.project_transcript_folder_file (id,"folderId","projectId","organizationId","contextId",status)
					VALUES ('c','transcripts','example-project','example-org','recording','IMPORTED')`;
				if (fixture.mode === "unchanged") {
					await tx.$executeRaw`UPDATE pg_temp.project_context_repository_sync_run SET status='UNCHANGED'`;
				}
				if (fixture.mode === "concurrent") {
					await tx.$executeRaw`UPDATE pg_temp.project_context_repository_sync_run SET status='SUCCEEDED',"startedAt"=now()-interval '5 minutes'`;
					await tx.$executeRaw`INSERT INTO pg_temp.project_context_repository_sync_run (id,"syncId","projectId","organizationId",generation,status,error,"startedAt","finishedAt")
						VALUES ('run-2','repo-sync','example-project','example-org',1,'FAILED','RUN_IN_PROGRESS',now()-interval '1 minute',now()-interval '1 minute')`;
					await tx.$executeRaw`UPDATE pg_temp.project_linked_meeting SET "deactivatedAt"=now()`;
					await tx.$executeRaw`UPDATE pg_temp.project_code_index SET "lastRefreshError"=null, "nextRefreshCheckAt"=now()-interval '12 minutes'`;
					await tx.$executeRaw`UPDATE pg_temp.project SET "pmStatusSyncEnabled"=false`;
					await tx.$executeRaw`UPDATE pg_temp.project_context SET "urlLastSyncedAt"=now()-interval '1 day', "urlNextRefreshAt"=now()-interval '5 minutes', "urlRefreshMode"='DAILY' WHERE id='page'`;
				}
				if (fixture.mode === "manual") {
					await tx.$executeRaw`UPDATE pg_temp.project_rag_settings SET "codeIndexRefreshInterval"='OFF'`;
					await tx.$executeRaw`UPDATE pg_temp.project SET status='ARCHIVED'`;
					await tx.$executeRaw`UPDATE pg_temp.project_context_repository_sync_run SET status='PARTIAL'`;
					await tx.$executeRaw`UPDATE pg_temp.project_linked_meeting SET source='UPLOAD'`;
					await tx.$executeRaw`UPDATE pg_temp.project_context SET "urlRefreshMode"='ONCE' WHERE id='page'`;
				}
				if (fixture.mode === "disconnected") {
					await tx.$executeRaw`UPDATE pg_temp.project_repository_integration SET status='DISCONNECTED'`;
					await tx.$executeRaw`UPDATE pg_temp.project SET "adoStatePollActive"=false`;
					await tx.$executeRaw`UPDATE pg_temp.project_context SET "urlActiveWorkflowId"='crawl' WHERE id='page'`;
					await tx.$executeRaw`UPDATE pg_temp.project_linked_meeting SET "consecutiveFailures"=0`;
				}
				return read(tx);
			});
		},
	};
});

it.skipIf(process.env.RUN_DB_INTEGRATION !== "1")(
	"reads all three sources in an organization-scoped transaction and skips blank documents",
	async () => {
		const url = new URL(process.env.DATABASE_URL ?? "");
		if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
			throw new Error(
				"Project brief SQL tests require loopback PostgreSQL.",
			);
		}
		const actor = {
			organizationId: "example-org",
			userId: "example-user",
			projectId: "example-project",
		};
		fixture.mode = "default";
		const updates = await readProjectBriefUpdates(actor, [
			"notes",
			"guide",
			"page",
		]);
		expect(
			await readProjectBriefUpdates(actor, ["old-file"]),
		).toContainEqual(
			expect.objectContaining({ kind: "folder", state: "overdue" }),
		);
		const folders = await readProjectBriefUpdates(actor, [
			"file",
			"foreign-folder",
			"recording",
		]);
		expect(JSON.stringify(folders)).not.toContain("private failure");
		expect(folders).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					sourceId: "file",
					kind: "folder",
					state: "changed",
					observedAt: expect.any(Date),
				}),
				expect.objectContaining({
					sourceId: "foreign-folder",
					kind: null,
					observedAt: null,
				}),
				expect.objectContaining({
					sourceId: "recording",
					kind: "meeting",
					state: "failed",
					observedAt: null,
				}),
			]),
		);
		expect(updates).toHaveLength(6);
		expect(JSON.stringify(updates)).not.toContain("private failure");
		expect(
			await readProjectBriefUpdates(actor, ["other", "excluded"]),
		).toHaveLength(3);
		expect(updates).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					sourceId: "notes",
					state: "failed",
					kind: "meeting",
					observedAt: expect.any(Date),
				}),
				expect.objectContaining({
					sourceId: "guide",
					state: "failed",
					kind: "repository",
					observedAt: null,
				}),
				expect.objectContaining({
					sourceId: "page",
					state: "overdue",
					kind: "link",
				}),
				expect.objectContaining({
					title: "Guide",
					content: "Approved",
				}),
				expect.objectContaining({
					title: "US-10",
					kind: "tickets",
					state: "overdue",
					content: expect.stringContaining("In review"),
				}),
				expect.objectContaining({
					title: "example-app",
					kind: "index",
					state: "failed",
					content: expect.stringContaining("aabbccdd1122"),
				}),
			]),
		);
		const ticket = updates.find((row) => row.kind === "tickets");
		const index = updates.find((row) => row.kind === "index");
		expect(
			ticket &&
				"updatedAt" in ticket &&
				ticket.observedAt &&
				ticket.observedAt > ticket.updatedAt,
		).toBe(true);
		expect(index?.observedAt).toEqual(
			index && "updatedAt" in index && index.updatedAt,
		);
		fixture.mode = "unchanged";
		expect(await readProjectBriefUpdates(actor, ["guide"])).toContainEqual(
			expect.objectContaining({
				sourceId: "guide",
				kind: "repository",
				state: "scheduled",
				observedAt: expect.any(Date),
			}),
		);
		for (const [mode, expected] of [
			[
				"concurrent",
				{
					repository: "scheduled",
					index: "scheduled",
					tickets: "limited",
					meeting: "paused",
					link: "scheduled",
				},
			],
			[
				"disconnected",
				{
					repository: "paused",
					tickets: "manual",
					meeting: "scheduled",
					link: "running",
				},
			],
			[
				"manual",
				{
					repository: "partial",
					index: "manual",
					tickets: "paused",
					meeting: "copy",
					link: "copy",
				},
			],
		] as const) {
			fixture.mode = mode;
			const rows = await readProjectBriefUpdates(actor, [
				"notes",
				"guide",
				"page",
			]);
			expect(
				Object.fromEntries(
					rows
						.filter((row) => row.kind)
						.map((row) => [row.kind, row.state]),
				),
			).toEqual(expected);
		}
	},
);
