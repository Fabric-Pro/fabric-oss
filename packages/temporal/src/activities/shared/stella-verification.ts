import { isDeepStrictEqual } from "node:util";
import { db, Permissions } from "@repo/database";
import { documentFolderDriveAdapter } from "@repo/integrations/document-folders";
import { resolveProjectPmRead } from "@repo/mcp/lib/project-pm-read";
import {
	guardDispatch,
	rethrowIfDispatchStopped,
} from "@repo/utils/dispatch-guard";
import { guardToolWriteForReadOnly } from "./read-only-gate";
import { type ChatActor, canUseProjectSources } from "./stella-context";

// A slow connector must not hold up an answer. Only send ids selected by
// Fabric. Never copy provider diagnostics, raw records or credentials into chat.
const WINDOW_MS = 3000;
async function bounded<T>(
	read: (signal: AbortSignal, deadline: number) => Promise<T>,
	fallback: T,
): Promise<T> {
	const deadline = Date.now() + WINDOW_MS;
	const timeout = AbortSignal.timeout(WINDOW_MS);
	const signal = (await guardDispatch(timeout)) ?? timeout;
	let abort: () => void = () => {};
	try {
		signal.throwIfAborted();
		const cancelled = new Promise<never>((_, reject) => {
			abort = () => reject(signal.reason);
			signal.addEventListener("abort", abort, { once: true });
		});
		return await Promise.race([read(signal, deadline), cancelled]);
	} catch (error) {
		rethrowIfDispatchStopped(error);
		return fallback;
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

async function ticketBinding(actor: ChatActor, id: string) {
	const row = await db.userStory.findFirst({
		where: {
			id,
			projectId: actor.projectId,
			project: { organizationId: actor.organizationId, deletedAt: null },
			mergedIntoStoryId: null,
			pmAutoHidden: false,
			draftingStage: { not: "DECLINED" },
		},
		select: {
			externalId: true,
			externalUrl: true,
			draftingStage: true,
			externalMcpServerId: true,
			updatedAt: true,
			project: {
				select: {
					projectManagementMcpConfigId: true,
					projectManagementMcpServerId: true,
					projectManagementContainerId: true,
				},
			},
		},
	});
	return row;
}

export async function verifyTicket(actor: ChatActor, id: string) {
	const unavailable =
		"External status unverified. Showing the Fabric roadmap.";
	return bounded<string | undefined>(async (signal) => {
		const row = await ticketBinding(actor, id);
		if (!row) {
			return unavailable;
		}
		if (!row.externalId && !row.externalUrl) {
			return;
		}
		if (
			row.draftingStage === "CLOSED" ||
			!row.externalMcpServerId ||
			row.externalMcpServerId !==
				row.project.projectManagementMcpServerId ||
			!row.project.projectManagementContainerId ||
			!row.project.projectManagementMcpConfigId ||
			!/^[1-9]\d{0,9}$/.test(row.externalId ?? "") ||
			!(await canUseProjectSources(actor, Permissions.STORY_READ))
		) {
			return unavailable;
		}
		if (
			await guardToolWriteForReadOnly(
				actor.projectId,
				"get_azure_devops_ticket_state",
			)
		) {
			return unavailable;
		}
		const { readAzureDevOpsTicketState } = await import("@repo/connectors");
		signal.throwIfAborted();
		const binding = await resolveProjectPmRead(actor);
		if (
			binding.status !== "ready" ||
			binding.target.projectId !==
				row.project.projectManagementContainerId
		) {
			return unavailable;
		}
		signal.throwIfAborted();
		const state = await readAzureDevOpsTicketState(
			binding.target,
			binding.pat,
			Number(row.externalId),
			signal,
		);
		if (!/^[\p{L}\p{N}][\p{L}\p{N} ()_/-]{0,79}$/u.test(state)) {
			return unavailable;
		}
		signal.throwIfAborted();
		const active = await resolveProjectPmRead(actor);
		const current = await ticketBinding(actor, id);
		if (
			active.status !== "ready" ||
			!isDeepStrictEqual(active.target, binding.target) ||
			!isDeepStrictEqual(current, row) ||
			!(await canUseProjectSources(actor, Permissions.STORY_READ))
		) {
			return unavailable;
		}
		return `Azure DevOps currently reports **${state.trim()}**.`;
	}, unavailable);
}

async function sourceBinding(actor: ChatActor, id: string) {
	const where = {
		projectId: actor.projectId,
		organizationId: actor.organizationId,
	};
	const row = await db.projectContext.findFirst({
		where: {
			...where,
			id,
			indexingExcluded: false,
			project: { deletedAt: null },
		},
		select: {
			updatedAt: true,
			repositorySync: {
				select: {
					id: true,
					organizationId: true,
					projectId: true,
					generation: true,
					ref: true,
					repositoryIntegrationId: true,
					repositoryIntegration: {
						select: {
							status: true,
							repositoryUrl: true,
							provider: true,
						},
					},
					lastAppliedCommitSha: true,
					automaticPausedReason: true,
					activeRunKey: true,
				},
			},
		},
	});
	if (!row) {
		return null;
	}
	const sync = row.repositorySync;
	if (sync) {
		if (
			sync.projectId !== actor.projectId ||
			sync.organizationId !== actor.organizationId ||
			sync.automaticPausedReason ||
			sync.activeRunKey ||
			!sync.lastAppliedCommitSha
		) {
			return null;
		}
		return { kind: "repository" as const, sync, updatedAt: row.updatedAt };
	}
	const files = await db.projectDocumentFolderFile.findMany({
		where: {
			...where,
			contextId: id,
			retiredAt: null,
			status: { in: ["IMPORTED", "FAILED"] },
			folder: { ...where, disconnectedAt: null },
		},
		select: {
			driveItemId: true,
			importedVersion: true,
			folder: {
				select: {
					id: true,
					provider: true,
					driveId: true,
					itemId: true,
					readerEpoch: true,
				},
			},
		},
		take: 2,
	});
	if (files.length !== 1 || !files[0].importedVersion) {
		return null;
	}
	return {
		kind: "folder" as const,
		file: files[0],
		updatedAt: row.updatedAt,
	};
}

export async function verifySource(
	actor: ChatActor,
	id: string,
	updatedAt: Date,
) {
	const unavailable = "Live check unavailable. Use only as a saved snapshot.";
	return bounded(async (signal, deadline) => {
		const source = await sourceBinding(actor, id);
		if (
			!source ||
			source.updatedAt.getTime() !== updatedAt.getTime() ||
			!(await canUseProjectSources(actor))
		) {
			return unavailable;
		}
		let note: string;
		if (source.kind === "repository") {
			if (
				!(await canUseProjectSources(
					actor,
					Permissions.REPOSITORY_READ,
				))
			) {
				return unavailable;
			}
			if (
				await guardToolWriteForReadOnly(
					actor.projectId,
					"get_repository_head",
				)
			) {
				return unavailable;
			}
			const { readRemoteHead } = await import(
				"../lib/repository-remote-head"
			);
			signal.throwIfAborted();
			const head = await readRemoteHead(
				{
					...actor,
					repositoryIntegrationId:
						source.sync.repositoryIntegrationId,
					ref: source.sync.ref,
				},
				deadline,
				signal,
			);
			if (head.kind !== "found") {
				return unavailable;
			}
			note =
				head.sha === source.sync.lastAppliedCommitSha
					? "Remote branch matches the last applied commit. This does not verify individual file contents."
					: "Remote branch changed since sync. This file may be outdated.";
			if (
				!(await canUseProjectSources(
					actor,
					Permissions.REPOSITORY_READ,
				))
			) {
				return unavailable;
			}
		} else {
			const { isFeatureEnabled } = await import("@repo/database");
			if (
				!(await isFeatureEnabled(
					"CLOUD_DRIVE_FOLDERS",
					actor.organizationId,
				))
			) {
				return unavailable;
			}
			if (
				await guardToolWriteForReadOnly(
					actor.projectId,
					"get_document_folder_item",
				)
			) {
				return unavailable;
			}
			const { folder, driveItemId, importedVersion } = source.file;
			const adapter = documentFolderDriveAdapter(folder.provider);
			signal.throwIfAborted();
			const reader = {
				userId: actor.userId,
				organizationId: actor.organizationId,
			};
			const own = await adapter.resolveOwnConnection(reader);
			if (
				own.status !== "connected" ||
				own.connection.organizationId !== reader.organizationId ||
				own.connection.userId !== reader.userId
			) {
				return unavailable;
			}
			signal.throwIfAborted();
			const result = await adapter.lookupItemsInFolder(
				own.connection,
				{
					driveId: folder.driveId,
					folderItemId: folder.itemId,
					itemIds: [driveItemId],
					includeVersion: true,
				},
				{ onProgress: () => signal.throwIfAborted() },
			);
			signal.throwIfAborted();
			const active = await adapter.resolveOwnConnection(reader);
			if (
				!isDeepStrictEqual(own, active) ||
				!(await isFeatureEnabled(
					"CLOUD_DRIVE_FOLDERS",
					actor.organizationId,
				))
			) {
				return unavailable;
			}
			const file = result.items[0];
			if (!file || file.itemId !== driveItemId) {
				return unavailable;
			}
			if (file.state === "gone" || file.state === "outside") {
				note =
					"The file is no longer visible in the connected folder. Treat the imported copy as historical.";
			} else if (file.state !== "inside" || !file.contentVersion) {
				return unavailable;
			} else {
				note =
					file.contentVersion === importedVersion
						? "Connected file version matches the imported copy."
						: "Connected file changed since import. Do not treat the excerpt as current.";
			}
		}
		if (
			!isDeepStrictEqual(source, await sourceBinding(actor, id)) ||
			!(await canUseProjectSources(actor))
		) {
			return unavailable;
		}
		return note;
	}, unavailable);
}
