import { db, hasOrganizationTie, type Prisma } from "@repo/database";
import { hasPermission, Permissions } from "@repo/permissions";
import { retrieveProjectContexts } from "@repo/rag";
import { workspaceDocumentLinkCommands } from "../../projects/lib/workspace-document-links";
import { effectiveProjectPermissions } from "../../time-tracking/lib/project-access";

export interface CrossProjectActor {
	userId: string;
	organizationId: string;
}

interface CrossProjectSource {
	projectId: string;
	projectName: string;
	status: "available" | "empty" | "unavailable";
}

interface WorkspaceReference {
	projectId: string;
	linkId: string;
	revision: string;
}

export class CrossProjectAccessError extends Error {
	constructor() {
		super(
			"Project context access changed or is unavailable. Select your projects again.",
		);
		this.name = "CrossProjectAccessError";
	}
}

function projectWhere(actor: CrossProjectActor): Prisma.ProjectWhereInput {
	return {
		organizationId: actor.organizationId,
		organization: { deletedAt: null },
		deletedAt: null,
		status: "ACTIVE",
		OR: [
			{ userId: actor.userId },
			{
				members: {
					some: {
						userId: actor.userId,
						acceptedAt: { not: null },
						OR: [
							{ expiresAt: null },
							{ expiresAt: { gt: new Date() } },
						],
					},
				},
			},
		],
	};
}

async function loadMemberProjects(
	actor: CrossProjectActor,
	options: {
		ids?: string[];
		search?: string;
		offset?: number;
		take?: number;
	},
) {
	if (!(await hasOrganizationTie(actor.userId, actor.organizationId))) {
		throw new CrossProjectAccessError();
	}
	const now = new Date();
	const rows = await db.project.findMany({
		where: {
			...projectWhere(actor),
			...(options.ids ? { id: { in: options.ids } } : {}),
			...(options.search
				? { name: { contains: options.search, mode: "insensitive" } }
				: {}),
		},
		select: {
			id: true,
			name: true,
			userId: true,
			members: {
				where: { userId: actor.userId },
				select: { role: true, acceptedAt: true, expiresAt: true },
			},
			organization: {
				select: {
					members: {
						where: { userId: actor.userId },
						select: { role: true },
					},
				},
			},
		},
		orderBy: [{ name: "asc" }, { id: "asc" }],
		skip: options.offset,
		take: options.take,
	});
	const projects = rows.filter((project) => {
		const permissions = effectiveProjectPermissions({
			organizationRole: project.organization?.members[0]?.role ?? null,
			member: project.members[0] ?? null,
			ownedByCaller: project.userId === actor.userId,
			now,
		});
		return (
			hasPermission(permissions, Permissions.CONTEXT_READ) &&
			hasPermission(permissions, Permissions.DOCUMENT_READ)
		);
	});
	return { projects, candidateCount: rows.length };
}

/** The membership predicate precedes role resolution, so an organization role cannot add a project. */
export async function listCrossProjectProjects(
	actor: CrossProjectActor,
	page: { offset: number; search: string },
) {
	const result = await loadMemberProjects(actor, {
		...page,
		take: 100,
	});
	const visible = result.projects;
	const current = await requireCrossProjectAccess(
		actor,
		visible.map((project) => project.id),
	);
	return {
		projects: current,
		nextOffset: result.candidateCount === 100 ? page.offset + 100 : null,
	};
}

async function requireCrossProjectAccess(
	actor: CrossProjectActor,
	projectIds: string[],
) {
	const { projects } = await loadMemberProjects(actor, { ids: projectIds });
	if (projects.length !== projectIds.length) {
		throw new CrossProjectAccessError();
	}
	return projects.map(({ id, name }) => ({ id, name }));
}

/** Only explicitly linked Workspace documents pass through their independent live read contract. */
async function readLinkedWorkspaceContext(
	actor: CrossProjectActor,
	projectId: string,
) {
	const commands = await workspaceDocumentLinkCommands();
	const scope = { ...actor, projectId };
	const page = await commands.list(scope, { limit: 2, offset: 0 });
	const references: WorkspaceReference[] = [];
	const excerpts: string[] = [];
	let unavailable = false;
	for (const link of page.links) {
		if (
			(link.availability !== "CURRENT" &&
				link.availability !== "UPDATED") ||
			!link.sourceRevision
		) {
			unavailable = true;
			continue;
		}
		const content = await commands.read(scope, {
			linkId: link.id,
			expectedRevision: link.sourceRevision,
			offset: 0,
			limit: 2_000,
		});
		references.push({
			projectId,
			linkId: link.id,
			revision: content.revision,
		});
		if (content.text.trim()) {
			excerpts.push(
				`Workspace document ${content.filename}\n${content.text}`,
			);
		}
	}
	return { references, excerpts, unavailable };
}

export async function prepareCrossProjectContext(
	actor: CrossProjectActor,
	projectIds: string[],
	query: string,
) {
	const projects = await requireCrossProjectAccess(actor, projectIds);
	const results = await Promise.all(
		projects.map(async (project) => {
			const [contextResult, documentResult, workspaceResult] =
				await Promise.allSettled([
					retrieveProjectContexts({
						...actor,
						projectId: project.id,
						query,
						topK: 4,
						skipRerank: true,
						scopeHydratedContext: true,
					}),
					db.projectDocument.findMany({
						where: {
							projectId: project.id,
							organizationId: actor.organizationId,
							isActive: true,
							status: {
								in: [
									"DRAFT",
									"IN_PROGRESS",
									"REVIEW",
									"COMPLETE",
								],
							},
						},
						select: { id: true, title: true, content: true },
						orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
						take: 2,
					}),
					readLinkedWorkspaceContext(actor, project.id),
				]);
			const contexts =
				contextResult.status === "fulfilled" ? contextResult.value : [];
			const documents =
				documentResult.status === "fulfilled"
					? documentResult.value
					: [];
			const workspace =
				workspaceResult.status === "fulfilled"
					? workspaceResult.value
					: { excerpts: [], references: [], unavailable: true };
			const excerpts = [
				...contexts
					.filter((context) => context.content.trim())
					.slice(0, 3)
					.map(
						(context) =>
							`Context ${context.sourceTitle ?? context.filename ?? context.id}\n${context.content.slice(0, 2_000)}`,
					),
				...documents
					.filter((document) => document.content.trim())
					.map(
						(document) =>
							`Document ${document.title}\n${document.content.slice(0, 2_000)}`,
					),
				...workspace.excerpts,
			];
			const unavailable =
				workspace.unavailable ||
				contextResult.status === "rejected" ||
				documentResult.status === "rejected";
			const source: CrossProjectSource = {
				projectId: project.id,
				projectName: project.name,
				status: unavailable
					? "unavailable"
					: excerpts.length
						? "available"
						: "empty",
			};
			return {
				source,
				content: excerpts.join("\n\n").slice(0, 16_000),
				references: workspace.references,
			};
		}),
	);
	async function assertCurrentAccess() {
		await requireCrossProjectAccess(actor, projectIds);
		const commands = await workspaceDocumentLinkCommands();
		try {
			await Promise.all(
				results
					.flatMap((result) => result.references)
					.map((reference) =>
						commands.read(
							{ ...actor, projectId: reference.projectId },
							{
								linkId: reference.linkId,
								expectedRevision: reference.revision,
								offset: 0,
								limit: 1,
							},
						),
					),
			);
		} catch {
			throw new CrossProjectAccessError();
		}
	}
	await assertCurrentAccess();
	return {
		sources: results.map((result) => result.source),
		context: JSON.stringify(
			results.map(({ source, content }) => ({ ...source, content })),
		),
		assertCurrentAccess,
	};
}
