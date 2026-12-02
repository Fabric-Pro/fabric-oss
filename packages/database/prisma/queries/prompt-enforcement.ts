import { db, type Prisma } from "../client";
import type { PromptTargetType, StoryKind } from "../generated/client";
import { type AuditActorType, recordAuditTx } from "./audit-log";
import { advisoryObjectKey } from "./lib/refresh-lock-key";
import { isPlatformAdmin } from "./platform-admin";

export interface PromptBindingAction {
	targetType: PromptTargetType;
	targetKey: string;
	documentType: string;
	storyKind: StoryKind | null;
}

export class PromptEnforcementError extends Error {
	constructor(
		public readonly code: "FORBIDDEN" | "CONFLICT",
		message: string,
	) {
		super(message);
		this.name = "PromptEnforcementError";
	}
}

function promptBindingActionKey(action: PromptBindingAction): string {
	return JSON.stringify([
		action.targetType,
		action.targetKey,
		action.documentType,
		action.storyKind,
	]);
}

/** Shared by enforcement and binding writes; unrelated actions do not block. */
export async function lockPromptBindingAction(
	tx: Prisma.TransactionClient,
	action: PromptBindingAction,
) {
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(5263941::int, ${advisoryObjectKey(promptBindingActionKey(action))}::int)`;
}

export async function lockPromptBindingActions(
	tx: Prisma.TransactionClient,
	actions: readonly PromptBindingAction[],
) {
	const ordered = [...actions].sort((a, b) => {
		const left = advisoryObjectKey(promptBindingActionKey(a));
		const right = advisoryObjectKey(promptBindingActionKey(b));
		return left - right;
	});
	for (const action of ordered) {
		await lockPromptBindingAction(tx, action);
	}
}

/** Prompt identity before action locks prevents delete from missing a new binding. */
export async function lockSystemPromptMutations(
	tx: Prisma.TransactionClient,
	promptIds: readonly string[],
) {
	const keys = [...new Set(promptIds.map(advisoryObjectKey))].sort(
		(a, b) => a - b,
	);
	for (const key of keys) {
		await tx.$executeRaw`SELECT pg_advisory_xact_lock(5263942::int, ${key}::int)`;
	}
}

export async function lockSystemPromptVersion(
	tx: Prisma.TransactionClient,
	promptVersionId: string,
) {
	const version = await tx.promptVersion.findUnique({
		where: { id: promptVersionId },
		select: { promptId: true },
	});
	if (version) {
		await lockSystemPromptMutations(tx, [version.promptId]);
	}
}

async function promptLineage(tx: Prisma.TransactionClient, promptId: string) {
	// UNION also terminates corrupt cyclic ancestry; siblings and ancestors of
	// the selected System prompt are never mistaken for its descendants.
	const rows = await tx.$queryRaw<{ id: string }[]>`
		WITH RECURSIVE lineage AS (
			SELECT id FROM prompt WHERE id = ${promptId}
			UNION
			SELECT child.id FROM prompt child
			JOIN lineage parent ON child."forkedFromId" = parent.id
		)
		SELECT id FROM lineage
	`;
	return rows.map((row) => row.id);
}

/** Called under the action lock, before any default or caller preference changes. */
export async function assertPromptBindingNotEnforced(
	tx: Prisma.TransactionClient,
	action: PromptBindingAction,
	write: {
		scope: string;
		projectId?: string | null;
		promptVersionId?: string;
	},
) {
	if (write.scope === "USER" || write.projectId) {
		return;
	}
	const system = await tx.promptBinding.findFirst({
		where: {
			...action,
			scope: "SYSTEM",
			userId: null,
			organizationId: null,
			projectId: null,
			isDefault: true,
			systemEnforced: true,
		},
		select: {
			promptVersionId: true,
			promptVersion: { select: { promptId: true } },
		},
	});
	if (!system) {
		return;
	}
	if (write.scope === "SYSTEM") {
		throw new PromptEnforcementError(
			"CONFLICT",
			"Disable enforcement before changing or clearing this System binding.",
		);
	}
	if (write.promptVersionId) {
		const version = await tx.promptVersion.findUnique({
			where: { id: write.promptVersionId },
			select: { promptId: true },
		});
		const lineage = await promptLineage(tx, system.promptVersion.promptId);
		if (version && lineage.includes(version.promptId)) {
			throw new PromptEnforcementError(
				"CONFLICT",
				"This action's System prompt is enforced. Its organization override cannot be made default; the saved prompt remains available.",
			);
		}
	}
}

export interface SetSystemPromptEnforcementInput {
	bindingId: string;
	expectedPromptVersionId: string;
	expectedUpdatedAt: Date;
	enabled: boolean;
	expectedClearedOrganizationBindings?: number;
}

/** Seeds may advance content, but cannot silently retarget an enforced action. */
export async function advanceSeededPromptBinding(
	bindingId: string,
	promptVersionId: string,
) {
	return db.$transaction(async (tx) => {
		const selected = await tx.promptBinding.findUnique({
			where: { id: bindingId },
			include: { promptVersion: { select: { promptId: true } } },
		});
		if (!selected) {
			return false;
		}
		if (selected.scope === "SYSTEM") {
			const next = await tx.promptVersion.findUnique({
				where: { id: promptVersionId },
				select: { promptId: true },
			});
			await lockSystemPromptMutations(tx, [
				selected.promptVersion.promptId,
				...(next ? [next.promptId] : []),
			]);
		}
		await lockPromptBindingAction(tx, selected);
		const binding = await tx.promptBinding.findUnique({
			where: { id: bindingId },
			include: { promptVersion: { select: { promptId: true } } },
		});
		if (!binding) {
			return false;
		}
		if (binding.systemEnforced) {
			const next = await tx.promptVersion.findUnique({
				where: { id: promptVersionId },
				select: { promptId: true },
			});
			if (!next || next.promptId !== binding.promptVersion.promptId) {
				return false;
			}
		}
		await tx.promptBinding.update({
			where: { id: bindingId },
			data: { promptVersionId },
		});
		return true;
	});
}

export async function listSystemPromptEnforcement(userId: string) {
	const user = await db.user.findUnique({
		where: { id: userId },
		select: { id: true, role: true },
	});
	if (!(await isPlatformAdmin(user))) {
		throw new PromptEnforcementError(
			"FORBIDDEN",
			"Only a current platform admin can inspect System prompt enforcement.",
		);
	}
	return db.promptBinding.findMany({
		where: {
			targetType: "AGENT",
			scope: "SYSTEM",
			userId: null,
			organizationId: null,
			projectId: null,
			isDefault: true,
			promptVersion: { prompt: { scope: "SYSTEM" } },
		},
		select: {
			id: true,
			targetType: true,
			targetKey: true,
			documentType: true,
			storyKind: true,
			promptVersionId: true,
			systemEnforced: true,
			updatedAt: true,
			promptVersion: { select: { promptId: true } },
		},
		orderBy: [
			{ targetKey: "asc" },
			{ documentType: "asc" },
			{ storyKind: "asc" },
		],
	});
}

/** An explicit platform action, never invoked by saves, seeds or resolution. */
export async function setSystemPromptEnforcement(
	input: SetSystemPromptEnforcementInput,
	actor: {
		userId: string;
		type: Extract<AuditActorType, "user" | "api_key">;
	},
) {
	return db.$transaction(async (tx) => {
		let user = await tx.user.findUnique({
			where: { id: actor.userId },
			select: { id: true, role: true, email: true, name: true },
		});
		if (!(await isPlatformAdmin(user, tx))) {
			throw new PromptEnforcementError(
				"FORBIDDEN",
				"Only a current platform admin can change System prompt enforcement.",
			);
		}
		const selected = await tx.promptBinding.findUnique({
			where: { id: input.bindingId },
			include: { promptVersion: { select: { promptId: true } } },
		});
		if (!selected) {
			throw new PromptEnforcementError(
				"CONFLICT",
				"The System binding changed. Refresh the Catalog.",
			);
		}
		const action: PromptBindingAction = {
			targetType: selected.targetType,
			targetKey: selected.targetKey,
			documentType: selected.documentType,
			storyKind: selected.storyKind,
		};
		await lockSystemPromptMutations(tx, [selected.promptVersion.promptId]);
		await lockPromptBindingAction(tx, action);
		user = await tx.user.findUnique({
			where: { id: actor.userId },
			select: { id: true, role: true, email: true, name: true },
		});
		if (!(await isPlatformAdmin(user, tx))) {
			throw new PromptEnforcementError(
				"FORBIDDEN",
				"Only a current platform admin can change System prompt enforcement.",
			);
		}
		const binding = await tx.promptBinding.findUnique({
			where: { id: input.bindingId },
			include: {
				promptVersion: {
					select: {
						promptId: true,
						prompt: { select: { scope: true } },
					},
				},
			},
		});
		if (
			!binding ||
			binding.targetType !== "AGENT" ||
			binding.scope !== "SYSTEM" ||
			!binding.isDefault ||
			binding.userId !== null ||
			binding.organizationId !== null ||
			binding.projectId !== null ||
			binding.promptVersion.prompt.scope !== "SYSTEM" ||
			binding.promptVersionId !== input.expectedPromptVersionId ||
			binding.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()
		) {
			throw new PromptEnforcementError(
				"CONFLICT",
				"The System binding changed. Refresh the Catalog before confirming.",
			);
		}
		if (binding.systemEnforced === input.enabled) {
			return {
				enabled: input.enabled,
				clearedOrganizationBindings: 0,
				changed: false,
				updatedAt: binding.updatedAt,
			};
		}

		const affected = input.enabled
			? await tx.promptBinding.findMany({
					where: {
						...action,
						scope: "ORG",
						userId: null,
						organizationId: { not: null },
						projectId: null,
						isDefault: true,
						promptVersion: {
							promptId: {
								in: await promptLineage(
									tx,
									binding.promptVersion.promptId,
								),
							},
						},
					},
					select: { id: true, organizationId: true },
				})
			: [];
		if (
			input.expectedClearedOrganizationBindings !== undefined &&
			affected.length !== input.expectedClearedOrganizationBindings
		) {
			throw new PromptEnforcementError(
				"CONFLICT",
				"The number of matching organization defaults changed. Nothing was cleared.",
			);
		}
		const updated = await tx.promptBinding.update({
			where: { id: binding.id },
			data: { systemEnforced: input.enabled },
		});
		if (affected.length) {
			const cleared = await tx.promptBinding.updateMany({
				where: {
					id: { in: affected.map((row) => row.id) },
					isDefault: true,
				},
				data: { isDefault: false },
			});
			if (cleared.count !== affected.length) {
				throw new PromptEnforcementError(
					"CONFLICT",
					"Organization defaults changed during confirmation. Nothing was changed by enforcement.",
				);
			}
		}
		const auditActor = {
			type: actor.type,
			userId: actor.userId,
			emailSnapshot: user?.email,
			nameSnapshot: user?.name,
		};
		const metadata = {
			...action,
			enabled: input.enabled,
			systemBindingId: binding.id,
			promptVersionId: binding.promptVersionId,
			cause: "explicit_system_prompt_enforcement_change",
		};
		await recordAuditTx(tx, {
			action: "activity.prompts.systemEnforcement.set",
			category: "activity",
			actor: auditActor,
			organizationId: null,
			resource: { type: "promptBinding", id: binding.id },
			metadata,
		});
		const organizations = new Map<string, string[]>();
		for (const row of affected) {
			if (row.organizationId) {
				const ids = organizations.get(row.organizationId) ?? [];
				ids.push(row.id);
				organizations.set(row.organizationId, ids);
			}
		}
		for (const [organizationId, bindingIds] of organizations) {
			await recordAuditTx(tx, {
				action: "activity.prompts.systemEnforcement.organizationOverrideCleared",
				category: "activity",
				actor: { type: "system" },
				organizationId,
				resource: { type: "promptBinding", id: binding.id },
				metadata: {
					...metadata,
					cause: "enforced_system_prompt_supersedes_organization_override",
					clearedBindingIds: bindingIds,
					clearedCount: bindingIds.length,
				},
			});
		}
		return {
			enabled: input.enabled,
			clearedOrganizationBindings: affected.length,
			changed: true,
			updatedAt: updated.updatedAt,
		};
	});
}
