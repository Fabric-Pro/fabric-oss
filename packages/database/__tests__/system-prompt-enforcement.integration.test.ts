import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { db } from "../prisma/client";
import * as audit from "../prisma/queries/audit-log";
import {
	advanceSeededPromptBinding,
	setSystemPromptEnforcement,
} from "../prisma/queries/prompt-enforcement";
import {
	bindPromptVersion,
	clearPromptBinding,
	createPromptVersion,
	deletePrompt,
	getBoundPromptVersion,
	listPromptCatalog,
} from "../prisma/queries/prompts";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";

const suffix = `${Date.now()}-${process.pid}`;
const actor = `example-enforcement-admin-${suffix}`;
const member = `example-enforcement-member-${suffix}`;
const organizations = [1, 2, 3].map(
	(n) => `example-enforcement-org-${n}-${suffix}`,
);
const project = `example-enforcement-project-${suffix}`;
const targetKey = `example_enforcement_${suffix}`;
const action = {
	targetType: "AGENT",
	targetKey,
	documentType: "GENERAL",
	storyKind: null,
} as const;
const prompts = [
	"ancestor",
	"system",
	"intermediate",
	"fork",
	"unrelated",
	"sibling",
].map((name) => `example-enforcement-${name}-${suffix}`);
const [ancestor, system, intermediate, fork, unrelated, sibling] = prompts;
let systemBindingId: string;
let preservedIds: string[];

async function current() {
	return db.promptBinding.findUniqueOrThrow({
		where: { id: systemBindingId },
	});
}

async function toggle(
	enabled: boolean,
	expectedClearedOrganizationBindings?: number,
) {
	const binding = await current();
	return setSystemPromptEnforcement(
		{
			bindingId: binding.id,
			expectedPromptVersionId: binding.promptVersionId,
			expectedUpdatedAt: binding.updatedAt,
			enabled,
			expectedClearedOrganizationBindings,
		},
		{ userId: actor, type: "user" },
	);
}

async function bindings() {
	return db.promptBinding.findMany({
		where: { targetKey },
		orderBy: { id: "asc" },
	});
}

async function events() {
	return db.auditLog.findMany({
		where: { resourceId: systemBindingId },
		orderBy: { createdAt: "asc" },
	});
}

describe.skipIf(!hasReachableDatabaseUrl())(
	"explicit System enforcement (Postgres)",
	() => {
		beforeAll(async () => {
			vi.stubEnv("OPERATOR_ORGANIZATION_ID", organizations[0]);
			const now = new Date();
			for (const [id, role] of [
				[actor, "admin"],
				[member, "user"],
			]) {
				await db.user.create({
					data: {
						id,
						name: "Example User",
						email: `${id}@example.com`,
						emailVerified: true,
						role,
						createdAt: now,
						updatedAt: now,
					},
				});
			}
			for (const id of organizations) {
				await db.organization.create({
					data: {
						id,
						name: "Example Organization",
						slug: id,
						createdAt: new Date(),
					},
				});
			}
			for (const userId of [actor, member]) {
				await db.member.create({
					data: {
						id: `${userId}-membership`,
						organizationId: organizations[0],
						userId,
						role: userId === actor ? "admin" : "owner",
						createdAt: new Date(),
					},
				});
			}
			await db.project.create({
				data: {
					id: project,
					name: "Example Project",
					userId: actor,
					organizationId: organizations[0],
				},
			});
			for (const id of prompts) {
				await db.prompt.create({
					data: {
						id,
						key: id,
						name: "Example Prompt",
						scope: id === fork ? "ORG" : "SYSTEM",
						organizationId: id === fork ? organizations[1] : null,
						createdBy: actor,
					},
				});
				await db.promptVersion.create({
					data: {
						id: `${id}-v1`,
						promptId: id,
						version: 1,
						content: "Example content",
						createdBy: actor,
						scope: id === fork ? "ORG" : "SYSTEM",
						organizationId: id === fork ? organizations[1] : null,
					},
				});
			}
			for (const [id, forkedFromId] of [
				[system, ancestor],
				[intermediate, system],
				[fork, intermediate],
				[sibling, ancestor],
			]) {
				await db.prompt.update({
					where: { id },
					data: { forkedFromId },
				});
			}
			await db.promptVersion.create({
				data: {
					id: `${system}-v2`,
					promptId: system,
					version: 2,
					content: "Example current content",
					createdBy: actor,
					scope: "SYSTEM",
				},
			});
		});

		beforeEach(async () => {
			vi.restoreAllMocks();
			await db.promptBinding.deleteMany({ where: { targetKey } });
			const root = await bindPromptVersion({
				...action,
				scope: "SYSTEM",
				promptVersionId: `${system}-v2`,
				isDefault: true,
			});
			systemBindingId = root.id;
			await bindPromptVersion({
				...action,
				scope: "ORG",
				organizationId: organizations[0],
				promptVersionId: `${system}-v1`,
				isDefault: true,
			});
			await bindPromptVersion({
				...action,
				scope: "ORG",
				organizationId: organizations[1],
				promptVersionId: `${fork}-v1`,
				isDefault: true,
			});
			const controls = await Promise.all([
				bindPromptVersion({
					...action,
					scope: "ORG",
					organizationId: organizations[2],
					promptVersionId: `${unrelated}-v1`,
					isDefault: true,
				}),
				bindPromptVersion({
					...action,
					scope: "USER",
					userId: member,
					promptVersionId: `${system}-v1`,
					isDefault: true,
				}),
				bindPromptVersion({
					...action,
					scope: "ORG",
					organizationId: organizations[0],
					projectId: project,
					promptVersionId: `${system}-v1`,
					isDefault: true,
				}),
				bindPromptVersion({
					...action,
					scope: "ORG",
					organizationId: organizations[0],
					documentType: "PRD",
					promptVersionId: `${system}-v1`,
					isDefault: true,
				}),
				bindPromptVersion({
					...action,
					scope: "ORG",
					organizationId: organizations[0],
					storyKind: "BUG",
					promptVersionId: `${system}-v1`,
					isDefault: true,
				}),
				bindPromptVersion({
					...action,
					targetType: "FEATURE",
					scope: "ORG",
					organizationId: organizations[0],
					promptVersionId: `${system}-v1`,
					isDefault: true,
				}),
			]);
			preservedIds = controls.map((row) => row.id);
		});

		afterAll(async () => {
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
			await db.$transaction(async (tx) => {
				await tx.$executeRaw`SET LOCAL app.audit_allow_delete = 'on'`;
				await tx.auditLog.deleteMany({
					where: {
						resourceType: "promptBinding",
						metadata: { path: ["targetKey"], equals: targetKey },
					},
				});
			});
			await db.promptBinding.deleteMany({ where: { targetKey } });
			await db.prompt.updateMany({
				where: { id: { in: prompts } },
				data: { forkedFromId: null },
			});
			await db.prompt.deleteMany({ where: { id: { in: prompts } } });
			await db.project.deleteMany({ where: { id: project } });
			await db.organization.deleteMany({
				where: { id: { in: organizations } },
			});
			await db.user.deleteMany({
				where: { id: { in: [actor, member] } },
			});
		});

		it("clears same-prompt older versions and multi-hop descendants only, preserving saved prompts and higher defaults", async () => {
			const before = (await bindings()).filter((row) =>
				preservedIds.includes(row.id),
			);
			const savedPrompts = await db.prompt.findMany({
				where: { id: { in: prompts } },
				orderBy: { id: "asc" },
			});
			const savedVersions = await db.promptVersion.findMany({
				where: { promptId: { in: prompts } },
				orderBy: { id: "asc" },
			});
			expect(await toggle(true, 2)).toMatchObject({
				enabled: true,
				changed: true,
				clearedOrganizationBindings: 2,
			});
			expect(
				(await bindings()).filter((row) =>
					preservedIds.includes(row.id),
				),
			).toEqual(before);
			expect(
				await db.prompt.findMany({
					where: { id: { in: prompts } },
					orderBy: { id: "asc" },
				}),
			).toEqual(savedPrompts);
			expect(
				await db.promptVersion.findMany({
					where: { promptId: { in: prompts } },
					orderBy: { id: "asc" },
				}),
			).toEqual(savedVersions);
			expect(
				await getBoundPromptVersion({
					...action,
					organizationId: organizations[0],
					userId: actor,
				}),
			).toMatchObject({ id: `${system}-v2` });
			expect(
				await getBoundPromptVersion({
					...action,
					organizationId: organizations[0],
					userId: member,
				}),
			).toMatchObject({ id: `${system}-v1` });
			const catalog = await listPromptCatalog({
				organizationId: organizations[1],
				userId: actor,
			});
			const entry = catalog.find(
				(row) =>
					row.targetKey === targetKey &&
					row.documentType === "GENERAL" &&
					row.storyKind === null,
			);
			expect(entry?.effectiveScope).toBe("SYSTEM");
			expect(
				entry?.prompts.find((row) => row.promptId === fork),
			).toMatchObject({ isDefault: false, isEffective: false });
			expect(
				entry?.prompts.find((row) => row.scope === "SYSTEM"),
			).toMatchObject({
				systemEnforced: true,
				bindingId: systemBindingId,
			});
			const auditRows = await events();
			expect(auditRows).toHaveLength(3);
			const notices = auditRows.filter((row) => row.organizationId);
			expect(notices.map((row) => row.organizationId).sort()).toEqual(
				organizations.slice(0, 2).sort(),
			);
			for (const notice of notices) {
				expect(notice).toMatchObject({
					actorType: "system",
					userId: null,
					actorEmailSnapshot: null,
					actorNameSnapshot: null,
				});
				expect(notice.metadata).toMatchObject({
					cause: "enforced_system_prompt_supersedes_organization_override",
					clearedCount: 1,
				});
			}
		});

		it("does not match ancestors or siblings of the selected System prompt", async () => {
			await bindPromptVersion({
				...action,
				scope: "ORG",
				organizationId: organizations[0],
				promptVersionId: `${ancestor}-v1`,
				isDefault: true,
			});
			await bindPromptVersion({
				...action,
				scope: "ORG",
				organizationId: organizations[1],
				promptVersionId: `${sibling}-v1`,
				isDefault: true,
			});
			const before = await bindings();
			expect(await toggle(true, 0)).toMatchObject({
				clearedOrganizationBindings: 0,
			});
			expect(
				(await bindings()).filter((row) => row.scope !== "SYSTEM"),
			).toEqual(before.filter((row) => row.scope !== "SYSTEM"));
		});

		it("rejects stale version, timestamp, expected count and org-owner authority without a mutation", async () => {
			const binding = await current();
			const base = {
				bindingId: binding.id,
				expectedPromptVersionId: binding.promptVersionId,
				expectedUpdatedAt: binding.updatedAt,
				enabled: true,
			};
			const before = await bindings();
			for (const input of [
				{ ...base, expectedPromptVersionId: `${system}-v1` },
				{ ...base, expectedUpdatedAt: new Date(0) },
				{ ...base, expectedClearedOrganizationBindings: 1 },
			]) {
				await expect(
					setSystemPromptEnforcement(input, {
						userId: actor,
						type: "user",
					}),
				).rejects.toMatchObject({ code: "CONFLICT" });
			}
			await expect(
				setSystemPromptEnforcement(base, {
					userId: member,
					type: "user",
				}),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(await bindings()).toEqual(before);
			expect(await events()).toHaveLength(0);
		});

		it("rolls back the cleanup and state when an organization activity write fails", async () => {
			const before = await bindings();
			const original = audit.recordAuditTx;
			vi.spyOn(audit, "recordAuditTx").mockImplementation(
				async (tx, input) => {
					if (input.organizationId)
						throw new Error("Example audit failure");
					await original(tx, input);
				},
			);
			await expect(toggle(true)).rejects.toThrow("Example audit failure");
			expect(await bindings()).toEqual(before);
			expect(await events()).toHaveLength(0);
		});

		it("serializes concurrent activation, emits once, and disables without resurrecting defaults", async () => {
			const binding = await current();
			const input = {
				bindingId: binding.id,
				expectedPromptVersionId: binding.promptVersionId,
				expectedUpdatedAt: binding.updatedAt,
				enabled: true,
			};
			await Promise.allSettled(
				[1, 2].map(() =>
					setSystemPromptEnforcement(input, {
						userId: actor,
						type: "user",
					}),
				),
			);
			expect((await current()).systemEnforced).toBe(true);
			expect(await events()).toHaveLength(3);
			expect(await toggle(true)).toMatchObject({
				changed: false,
				clearedOrganizationBindings: 0,
			});
			const beforeDisable = (await bindings()).filter(
				(row) => row.scope !== "SYSTEM",
			);
			await toggle(false, 0);
			expect(
				(await bindings()).filter((row) => row.scope !== "SYSTEM"),
			).toEqual(beforeDisable);
			expect(await events()).toHaveLength(4);
		});

		it("rejects reintroduction and System replacement but permits unrelated, personal and project defaults", async () => {
			await toggle(true);
			await expect(
				bindPromptVersion({
					...action,
					scope: "ORG",
					organizationId: organizations[1],
					promptVersionId: `${fork}-v1`,
					isDefault: true,
				}),
			).rejects.toMatchObject({ code: "CONFLICT" });
			await expect(
				clearPromptBinding({ ...action, scope: "SYSTEM" }),
			).rejects.toMatchObject({ code: "CONFLICT" });
			await expect(
				bindPromptVersion({
					...action,
					scope: "SYSTEM",
					promptVersionId: `${unrelated}-v1`,
					isDefault: true,
				}),
			).rejects.toMatchObject({ code: "CONFLICT" });
			await expect(
				deletePrompt({ id: system, deletedBy: actor }),
			).rejects.toMatchObject({ code: "CONFLICT" });
			await bindPromptVersion({
				...action,
				scope: "ORG",
				organizationId: organizations[0],
				promptVersionId: `${unrelated}-v1`,
				isDefault: true,
			});
			await bindPromptVersion({
				...action,
				scope: "USER",
				userId: member,
				promptVersionId: `${system}-v1`,
				isDefault: true,
			});
			await bindPromptVersion({
				...action,
				scope: "ORG",
				organizationId: organizations[0],
				projectId: project,
				promptVersionId: `${system}-v1`,
				isDefault: true,
			});
		});

		it("keeps enforcement on same-prompt version advances and prevents seed retargets", async () => {
			await toggle(true);
			const next = await createPromptVersion({
				promptId: system,
				content: "Example later content",
				createdBy: actor,
			});
			expect(await current()).toMatchObject({
				systemEnforced: true,
				promptVersionId: next.id,
			});
			expect(
				await advanceSeededPromptBinding(
					systemBindingId,
					`${unrelated}-v1`,
				),
			).toBe(false);
			expect(await current()).toMatchObject({
				systemEnforced: true,
				promptVersionId: next.id,
			});
			expect(
				await advanceSeededPromptBinding(
					systemBindingId,
					`${system}-v2`,
				),
			).toBe(true);
			expect(await current()).toMatchObject({
				systemEnforced: true,
				promptVersionId: `${system}-v2`,
			});
			expect(await events()).toHaveLength(3);
		});

		it("ordinary System default saves leave org defaults and enforcement unchanged", async () => {
			const before = (await bindings()).filter(
				(row) => row.scope === "ORG",
			);
			await bindPromptVersion({
				...action,
				scope: "SYSTEM",
				promptVersionId: `${system}-v1`,
				isDefault: true,
			});
			expect((await current()).systemEnforced).toBe(false);
			expect(
				(await bindings()).filter((row) => row.scope === "ORG"),
			).toEqual(before);
			expect(await events()).toHaveLength(0);
		});
	},
);
