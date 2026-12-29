import {
	db,
	hasProjectAccess,
	isProjectSoftDeleted,
	type Prisma,
} from "@repo/database";
import {
	createOrganizationContext,
	runWithTenantContext,
} from "@repo/database/src/tenant-context";
import { withRLSContext } from "@repo/database/src/tenant-db";
import { hasPermission, Permissions } from "@repo/permissions";
import {
	type BriefSync,
	type ContextCheck,
	contextChecks,
} from "@repo/rag/lib/context-quality/source-freshness";
import { resolveEffectiveProjectPermissions } from "../../../lib/effective-project-permissions";
import type { ContextManifestActor } from "./context-manifest-reader";

type RecordRow = Update | ContextCheck;
type Update = {
	title: string;
	content: string;
	updatedAt: Date;
} & Partial<BriefSync>;
async function permissions(actor: ContextManifestActor) {
	const { projectId, userId, organizationId } = actor;
	const [access, visible, deleted, member] = await Promise.all([
		resolveEffectiveProjectPermissions(projectId, userId),
		hasProjectAccess(projectId, userId, organizationId),
		isProjectSoftDeleted(projectId),
		db.member.findFirst({
			where: { organizationId, userId },
			select: { id: true },
		}),
	]);
	if (
		!visible ||
		deleted ||
		!member ||
		!access ||
		access.source === "none" ||
		access.isVisible === false ||
		access.organizationDeleted ||
		access.organizationId !== organizationId
	) {
		return null;
	}
	return access.permissions;
}

// The project brief only reads local snapshots. In particular a ticket's
// status describes Fabric's copy, and an index is not a live branch head.
export async function readProjectBriefUpdates(
	actor: ContextManifestActor,
	contextIds: readonly string[] = [],
) {
	const { projectId, organizationId, userId } = actor;
	if (!projectId || !organizationId || !userId) {
		return [];
	}
	const before = await permissions(actor);
	if (!before) {
		return [];
	}
	const readers: {
		permission: (typeof Permissions)[keyof typeof Permissions];
		read: (tx: Prisma.TransactionClient) => Promise<RecordRow[]>;
	}[] = [
		{
			// Linked imports go through the context reader so an excluded or
			// withdrawn source cannot reappear through its document copy.
			permission: Permissions.DOCUMENT_READ,
			read: (tx: Prisma.TransactionClient) => tx.$queryRaw<Update[]>`
				SELECT left(d.title, 140) AS title, left(d.content, 4200) AS content, d."updatedAt"
				FROM project_document d JOIN project p ON p.id = d."projectId"
				WHERE d."projectId" = ${projectId} AND p."organizationId" = ${organizationId}
				AND d."organizationId" = ${organizationId} AND p."deletedAt" IS NULL
				AND d."sourceContextId" IS NULL
				AND d."isActive" AND d.status='COMPLETE' AND left(d.content, 4200) ~ '[^[:space:]]'
				ORDER BY d."updatedAt" DESC, d.id DESC LIMIT 1`,
		},
		{
			// Match withVisibleStories, omit closed or merged work, and use
			// the canonical edit clock instead of analysis/embedding writes.
			permission: Permissions.STORY_READ,
			read: (tx: Prisma.TransactionClient) => tx.$queryRaw<Update[]>`
				SELECT left(s.identifier, 80) AS title,
				concat(left(s.title, 300), '. Status in Fabric: ', left(st.name, 80)) AS content,
				COALESCE(s."lastEditedAt", s."createdAt") AS "updatedAt",
				'tickets' AS kind,
				CASE WHEN p."projectManagementMcpServerId" IS NULL OR p."projectManagementContainerId" IS NULL
					OR s."externalMcpServerId" IS DISTINCT FROM p."projectManagementMcpServerId" THEN 'unknown'
					WHEN p.status='ARCHIVED' THEN 'paused'
					WHEN NOT p."adoStatePollActive" THEN 'manual'
					WHEN NOT p."pmStatusSyncEnabled" THEN 'limited'
					WHEN p."lastAdoStatePollAt" IS NULL THEN 'unknown'
					WHEN p."lastAdoStatePollAt" < (now() AT TIME ZONE 'UTC')-interval '2 hours' THEN 'overdue'
					ELSE 'scheduled' END AS state,
				CASE WHEN p."adoStatePollActive" AND s."externalMcpServerId"=p."projectManagementMcpServerId"
					AND p."projectManagementContainerId" IS NOT NULL THEN p."lastAdoStatePollAt" END AS "observedAt"
				FROM user_story s JOIN project p ON p.id=s."projectId"
				JOIN project_story_status st ON st.id=s."statusId" AND st."projectId"=p.id
				WHERE s."projectId"=${projectId} AND p."organizationId"=${organizationId}
				AND p."deletedAt" IS NULL AND s."externalId" IS NOT NULL
				AND (s.kind <> 'INITIATIVE' OR p."initiativesEnabled")
				AND NOT s."pmAutoHidden" AND s."mergedIntoStoryId" IS NULL
				AND s."draftingStage" NOT IN ('DECLINED', 'CLOSED')
				ORDER BY COALESCE(s."lastEditedAt", s."createdAt") DESC, s.id DESC LIMIT 1`,
		},
		{
			permission: Permissions.REPOSITORY_READ,
			read: (tx: Prisma.TransactionClient) => tx.$queryRaw<Update[]>`
				SELECT left(r."repositoryName", 120) AS title,
				concat('Last indexed commit ',left(i."commitSha", 12),' on ',left(i.branch, 100),'. This is an index snapshot only.') AS content,
				i."indexedAt" AS "updatedAt", 'index' AS kind, i."indexedAt" AS "observedAt",
				CASE WHEN cfg."codeSearchMode" <> 'RAG' OR cfg."codeIndexRefreshInterval"='OFF' THEN 'manual'
					WHEN i."lastRefreshError" IS NOT NULL AND i."lastRefreshCheckAt" >= i."indexedAt" THEN 'failed'
					WHEN cfg.id IS NULL THEN 'unknown'
					-- The index poll runs every 15 minutes and has 14 minutes to finish.
					WHEN i."nextRefreshCheckAt" < (now() AT TIME ZONE 'UTC')-interval '30 minutes' THEN 'overdue'
					WHEN i."nextRefreshCheckAt" IS NULL THEN 'unknown'
					ELSE 'scheduled' END AS state
				FROM project_code_index i JOIN project p ON p.id=i."projectId"
				JOIN project_repository_integration r ON r.id=i."repositoryIntegrationId" AND r."projectId"=p.id
				LEFT JOIN project_rag_settings cfg ON cfg."projectId"=p.id AND cfg."organizationId"=p."organizationId"
				WHERE i."projectId"=${projectId} AND p."organizationId"=${organizationId}
				AND p."deletedAt" IS NULL AND i."organizationId"=${organizationId}
				AND r."includedInCodeSearch" AND r.status='ACTIVE'
				AND i.status='READY' AND i."commitSha" ~ '^[0-9a-fA-F]{7,64}$'
				ORDER BY i."indexedAt" DESC, i.id DESC LIMIT 1`,
		},
	].filter((r) => hasPermission(before, r.permission));
	if (contextIds.length && hasPermission(before, Permissions.CONTEXT_READ)) {
		readers.push({
			permission: Permissions.CONTEXT_READ,
			read: (tx) => contextChecks(tx, actor, [...contextIds.slice(0, 3)]),
		});
	}
	if (!readers.length) {
		return [];
	}
	// Isolate independent reads so a failed query cannot abort another
	// source's transaction. Never return data after an authorization failure.
	const rows = await runWithTenantContext(
		createOrganizationContext(organizationId, userId),
		() =>
			Promise.allSettled(
				readers.map(({ read }) => withRLSContext(db, read)),
			),
	);
	const after = await permissions(actor);
	if (!after) {
		return [];
	}
	return rows
		.flatMap((result, i) => {
			if (result.status === "rejected") {
				console.warn(
					"[Stella] Project brief snapshot unavailable",
					readers[i].permission,
				);
				return [];
			}
			return hasPermission(after, readers[i].permission)
				? result.value
				: [];
		})
		.filter((row) => "sourceId" in row || row.content.trim())
		.sort(
			(a, b) =>
				("updatedAt" in b ? b.updatedAt.getTime() : 0) -
				("updatedAt" in a ? a.updatedAt.getTime() : 0),
		);
}
