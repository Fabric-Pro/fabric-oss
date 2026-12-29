import { hasPermission, Permissions } from "@repo/database";
import {
	contextChecks,
	syncNote,
} from "@repo/rag/lib/context-quality/source-freshness";
import type { RetrievedContext } from "@repo/rag/lib/project-contexts/retrieval";

export type ChatActor = {
	projectId: string;
	userId: string;
	organizationId: string;
};

export async function canUseProjectSources(
	actor: ChatActor,
	permission: (typeof Permissions)[keyof typeof Permissions] = Permissions.CONTEXT_READ,
) {
	const { projectId, userId, organizationId } = actor;
	if (!projectId || !userId || !organizationId) {
		return false;
	}
	const { resolveEffectiveProjectPermissions } = await import(
		"@repo/rag/lib/context-quality/project-access"
	);
	const { db, hasProjectAccess, isProjectSoftDeleted } = await import(
		"@repo/database"
	);
	const [access, member, visible, deleted] = await Promise.all([
		resolveEffectiveProjectPermissions(projectId, userId),
		db.member.findFirst({
			where: { userId, organizationId },
			select: { id: true },
		}),
		hasProjectAccess(projectId, userId, organizationId),
		isProjectSoftDeleted(projectId),
	]);
	return Boolean(
		member &&
			visible &&
			!deleted &&
			access &&
			access.source !== "none" &&
			access.isVisible !== false &&
			access.organizationId === organizationId &&
			!access.organizationDeleted &&
			hasPermission(access.permissions, permission),
	);
}

export function canReadStellaTicket(actor: ChatActor) {
	return canUseProjectSources(actor, Permissions.STORY_READ);
}

async function readChecks(actor: ChatActor, ids: string[]) {
	const { db, findConfidentialTranscriptContextIds } = await import(
		"@repo/database"
	);
	const { createOrganizationContext, runWithTenantContext } = await import(
		"@repo/database/src/tenant-context"
	);
	const { withRLSContext } = await import("@repo/database/src/tenant-db");
	const [checks, privateIds] = await runWithTenantContext(
		createOrganizationContext(actor.organizationId, actor.userId),
		() =>
			Promise.all([
				withRLSContext(db, (tx) => contextChecks(tx, actor, ids)),
				findConfidentialTranscriptContextIds({
					contextIds: ids,
					projectId: actor.projectId,
				}),
			]),
	);
	return new Map(
		checks
			.filter((c) => !privateIds.has(c.sourceId))
			.map((c) => [c.sourceId, c]),
	);
}

// URL pages and chat bundles can disappear independently of their parent.
async function currentChildren(actor: ChatActor, hits: RetrievedContext[]) {
	const rows = hits.filter((r) => r.chatSource?.child);
	const valid = new Set<RetrievedContext>();
	if (!rows.length) {
		return valid;
	}
	const { db } = await import("@repo/database");
	await Promise.all(
		(["bundle", "page"] as const).map(async (kind) => {
			const selected = rows.filter((r) => r.chatSource?.child === kind);
			if (!selected.length) {
				return;
			}
			const query = {
				where: {
					projectId: actor.projectId,
					organizationId: actor.organizationId,
					id: { in: selected.map((r) => r.id) },
				},
				select: { id: true, parentContextId: true, content: true },
			} as const;
			const children =
				kind === "page"
					? await db.projectContextUrlPage.findMany(query)
					: await db.projectContextConversationBundle.findMany(query);
			for (const row of selected) {
				if (
					children.some(
						(c) =>
							c.id === row.id &&
							c.parentContextId === row.chatSource?.id &&
							c.content === row.content,
					)
				) {
					valid.add(row);
				}
			}
		}),
	);
	return valid;
}

/** Only SQL-backed source identities can authorize a lookup. Never follow a URL,
 * folder id or repository ref supplied by the model or by a vector hit. */
export async function checkProjectSources(
	actor: ChatActor,
	hits: RetrievedContext[],
) {
	const ids = [
		...new Set(
			hits.flatMap((row) => (row.chatSource ? [row.chatSource.id] : [])),
		),
	].slice(0, 32);
	let checks = ids.length
		? await readChecks(actor, ids)
		: new Map<string, never>();
	// Check only the highest ranked stale sources, once per read. Re-read
	// receipts after network I/O so a concurrent withdrawal still wins.
	const stale = Array.from(checks.values())
		.filter((c) =>
			hits.some(
				({ chatSource: s }) =>
					s &&
					s.id === c.sourceId &&
					(!s.updatedAt ||
						s.updatedAt === c.sourceUpdatedAt.toISOString()),
			),
		)
		.filter(
			(c) =>
				(c.kind === "repository" || c.kind === "folder") &&
				[
					"changed",
					"overdue",
					"failed",
					"manual",
					"partial",
					"unknown",
				].includes(c.state),
		)
		.sort((a, b) => ids.indexOf(a.sourceId) - ids.indexOf(b.sourceId))
		.slice(0, 2);
	const live = new Map<string, string>();
	if (stale.length) {
		const { verifySource } = await import("./stella-verification");
		await Promise.all(
			stale.map(async (c) =>
				live.set(
					c.sourceId,
					await verifySource(actor, c.sourceId, c.sourceUpdatedAt),
				),
			),
		);
		checks = await readChecks(actor, ids);
	}
	const notes = new Map<string, string>();
	const children = await currentChildren(actor, hits);
	const results = hits.filter((row) => {
		const source = row.chatSource;
		if (
			!source ||
			(source.child ? !children.has(row) : !source.updatedAt)
		) {
			return false;
		}
		const check = checks.get(source.id);
		if (
			!check ||
			(source.updatedAt &&
				source.updatedAt !== check.sourceUpdatedAt.toISOString())
		) {
			return false;
		}
		const note =
			syncNote(check, 0) ||
			`Saved in Fabric ${check.sourceUpdatedAt.toISOString()}`;
		const verification = live.get(check.sourceId);
		notes.set(
			row.id,
			`${note}${verification ? ` · ${verification}` : ""}\n`,
		);
		return true;
	});
	if (!(await canUseProjectSources(actor))) {
		return { results: [], notes: new Map<string, string>(), denied: true };
	}
	return { results, notes };
}
