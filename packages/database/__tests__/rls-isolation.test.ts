/**
 * Database-Level Row Level Security (RLS) Tests
 *
 * These tests verify that PostgreSQL RLS policies correctly enforce tenant isolation
 * at the database level. This provides defense-in-depth alongside application-level filtering.
 *
 * IMPORTANT: These tests require a real PostgreSQL database with RLS policies enabled.
 * Run with: pnpm --filter @repo/database test:rls
 */

import {
	MAX_ATTACHMENT_RETENTION_DAYS,
	MIN_ATTACHMENT_RETENTION_DAYS,
} from "@repo/utils/attachment";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../prisma/client";
import type { Prisma } from "../prisma/generated/client";
import { getMinimumAttachmentRetentionOverride } from "../prisma/queries/projects/attachment-retention";
import { asRlsRole, ensureRlsTestRole } from "./_helpers/rls-role";

describe("PostgreSQL RLS Policies", () => {
	const TEST_USERS = {
		userA: "test-user-a-rls",
		userB: "test-user-b-rls",
	};

	const TEST_ORGS = {
		orgA: "test-org-a-rls",
		orgB: "test-org-b-rls",
	};

	beforeEach(() => {
		expect.hasAssertions();
	});

	beforeAll(async () => {
		// Provision the restricted RLS role before any fixtures are created
		// (this hook is registered before the nested-describe fixtures).
		await ensureRlsTestRole();

		const now = new Date();

		// Create test users. `User.createdAt` has no schema default, so it must
		// be supplied explicitly (mirrors the organization/member creates below).
		await db.user.upsert({
			where: { id: TEST_USERS.userA },
			update: {},
			create: {
				id: TEST_USERS.userA,
				name: "Test User A",
				email: "user-a-rls@example.com",
				emailVerified: true,
				onboardingComplete: false,
				createdAt: now,
				updatedAt: now,
			} as Prisma.UserUncheckedCreateInput,
		});

		await db.user.upsert({
			where: { id: TEST_USERS.userB },
			update: {},
			create: {
				id: TEST_USERS.userB,
				name: "Test User B",
				email: "user-b-rls@example.com",
				emailVerified: true,
				onboardingComplete: false,
				createdAt: now,
				updatedAt: now,
			} as Prisma.UserUncheckedCreateInput,
		});

		// Create test organizations
		await db.organization.upsert({
			where: { id: TEST_ORGS.orgA },
			update: {},
			create: {
				id: TEST_ORGS.orgA,
				name: "Test Org A",
				createdAt: new Date(),
			},
		});

		await db.organization.upsert({
			where: { id: TEST_ORGS.orgB },
			update: {},
			create: {
				id: TEST_ORGS.orgB,
				name: "Test Org B",
				createdAt: new Date(),
			},
		});

		// Create memberships
		await db.member.upsert({
			where: {
				organizationId_userId: {
					organizationId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
			},
			update: {},
			create: {
				organizationId: TEST_ORGS.orgA,
				userId: TEST_USERS.userA,
				role: "owner",
				createdAt: new Date(),
			},
		});

		await db.member.upsert({
			where: {
				organizationId_userId: {
					organizationId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
			},
			update: {},
			create: {
				organizationId: TEST_ORGS.orgA,
				userId: TEST_USERS.userB,
				role: "member",
				createdAt: new Date(),
			},
		});

		await db.member.upsert({
			where: {
				organizationId_userId: {
					organizationId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
			},
			update: {},
			create: {
				organizationId: TEST_ORGS.orgB,
				userId: TEST_USERS.userA,
				role: "owner",
				createdAt: new Date(),
			},
		});
	});

	afterAll(async () => {
		// Cleanup test data
		await db.mCPConfig.deleteMany({
			where: {
				OR: [
					{ userId: TEST_USERS.userA },
					{ userId: TEST_USERS.userB },
					{ organizationId: TEST_ORGS.orgA },
					{ organizationId: TEST_ORGS.orgB },
				],
			},
		});

		await db.member.deleteMany({
			where: {
				OR: [
					{ userId: TEST_USERS.userA },
					{ userId: TEST_USERS.userB },
				],
			},
		});

		await db.organization.deleteMany({
			where: { id: { in: [TEST_ORGS.orgA, TEST_ORGS.orgB] } },
		});

		await db.user.deleteMany({
			where: { id: { in: [TEST_USERS.userA, TEST_USERS.userB] } },
		});
	});

	describe.each(["episodic_memory", "orchestrator_memory_preferences"])(
		"Advisor memory RLS: %s",
		(table) => {
			const prefix = `example-${table}`;
			const owners = [
				["personal", TEST_USERS.userA, null],
				["colleague-personal", TEST_USERS.userB, null],
				["own", TEST_USERS.userA, TEST_ORGS.orgA],
				["colleague", TEST_USERS.userB, TEST_ORGS.orgA],
				["other-org", TEST_USERS.userA, TEST_ORGS.orgB],
			] as const;
			const context = {
				type: "organization",
				tenantId: TEST_ORGS.orgA,
				userId: TEST_USERS.userA,
			} as const;
			// table comes from the fixed describe.each list above.
			const selectIds = (tx: Prisma.TransactionClient) =>
				tx.$queryRawUnsafe<{ id: string }[]>(
					`SELECT id FROM "${table}" ORDER BY id`,
				);

			beforeAll(async () => {
				for (const [key, userId, organizationId] of owners) {
					const ownership = {
						id: `${prefix}-${key}`,
						userId,
						organizationId,
					};
					if (table === "episodic_memory") {
						await db.episodicMemory.create({
							data: {
								...ownership,
								conversationId: `${prefix}-conversation-${key}`,
								title: "Example conversation",
								summary: "Example summary",
								keyTopics: [],
								userIntents: [],
								outcome: "completed",
								messageCount: 2,
								turnCount: 1,
								toolsUsed: [],
								agentsUsed: [],
								conversationStartedAt: new Date(),
							},
						});
					} else {
						await db.orchestratorMemoryPreferences.create({
							data: {
								...ownership,
								recentProjectIds: [],
								recentWorkspaceIds: [],
							},
						});
					}
				}
			});

			afterAll(async () => {
				await db.$executeRawUnsafe(
					`DELETE FROM "${table}" WHERE id LIKE $1`,
					`${prefix}-%`,
				);
			});

			it("enables and forces RLS with a tenant policy", async () => {
				const rows = await db.$queryRaw<
					{ enabled: boolean; forced: boolean; policy: boolean }[]
				>`
					SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
					EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid
					AND p.polname = 'tenant_isolation') AS policy
					FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
					WHERE n.nspname = 'public' AND c.relname = ${table}`;
				expect(rows).toEqual([
					{ enabled: true, forced: true, policy: true },
				]);
			});

			it("reads only the requesting user's organization rows", async () => {
				expect(await asRlsRole(context, selectIds)).toEqual([
					{ id: `${prefix}-own` },
				]);
			});

			it("reads only the requesting user's organization-less rows", async () => {
				expect(
					await asRlsRole(
						{
							type: "personal",
							tenantId: TEST_USERS.userA,
							userId: TEST_USERS.userA,
						},
						selectIds,
					),
				).toEqual([{ id: `${prefix}-personal` }]);
			});

			it("fails closed without tenant context", async () => {
				expect(await asRlsRole({ type: "none" }, selectIds)).toEqual(
					[],
				);
			});

			it.each(["colleague", "other-org"])(
				"cannot update %s rows",
				async (key) => {
					const count = await asRlsRole(context, (tx) =>
						tx.$executeRawUnsafe(
							`UPDATE "${table}" SET "userId" = "userId" WHERE id = $1`,
							`${prefix}-${key}`,
						),
					);
					expect(count).toBe(0);
				},
			);

			it("can update its own organization row", async () => {
				const count = await asRlsRole(context, (tx) =>
					tx.$executeRawUnsafe(
						`UPDATE "${table}" SET "userId" = "userId" WHERE id = $1`,
						`${prefix}-own`,
					),
				);
				expect(count).toBe(1);
			});

			it.each([
				["userId", TEST_USERS.userB],
				["organizationId", TEST_ORGS.orgB],
			])(
				"cannot transfer its row's %s outside its context",
				async (column, value) => {
					await expect(
						asRlsRole(context, (tx) =>
							tx.$executeRawUnsafe(
								`UPDATE "${table}" SET "${column}" = $1 WHERE id = $2`,
								value,
								`${prefix}-own`,
							),
						),
					).rejects.toThrow(/row-level security/);
				},
			);
		},
	);

	describe("MCPConfig RLS Isolation", () => {
		let personalConfigA: string;
		let orgAConfigA: string;
		let orgAConfigB: string;
		let orgBConfigA: string;

		beforeAll(async () => {
			// MCPConfig.mcpServerId is a FK to MCPServer; the parent row must
			// exist before any config insert. Seeded on the privileged db.
			await db.mCPServer.upsert({
				where: { id: "test-server" },
				update: {},
				create: {
					id: "test-server",
					key: "test-server",
					name: "Test MCP Server",
				},
			});

			// Create test configs
			// Personal config for User A
			personalConfigA = (
				await db.mCPConfig.create({
					data: {
						mcpServerId: "test-server",
						userId: TEST_USERS.userA,
						organizationId: null,
						authType: "NONE",
						enabled: true,
					},
				})
			).id;

			// Org A config for User A (per-user within org)
			orgAConfigA = (
				await db.mCPConfig.create({
					data: {
						mcpServerId: "test-server",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgA,
						authType: "NONE",
						enabled: true,
					},
				})
			).id;

			// Org A config for User B (per-user within org)
			orgAConfigB = (
				await db.mCPConfig.create({
					data: {
						mcpServerId: "test-server",
						userId: TEST_USERS.userB,
						organizationId: TEST_ORGS.orgA,
						authType: "NONE",
						enabled: true,
					},
				})
			).id;

			// Org B config for User A
			orgBConfigA = (
				await db.mCPConfig.create({
					data: {
						mcpServerId: "test-server",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgB,
						authType: "NONE",
						enabled: true,
					},
				})
			).id;
		});

		it("should allow User A to read their personal config", async () => {
			const config = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.mCPConfig.findUnique({ where: { id: personalConfigA } }),
			);

			expect(config).not.toBeNull();
			expect(config?.id).toBe(personalConfigA);
		});

		it("should NOT allow User A to read User B's personal config (actual)", async () => {
			// First create User B's personal config (fixture — on the privileged db)
			const userBPersonalConfig = (
				await db.mCPConfig.create({
					data: {
						mcpServerId: "test-server",
						userId: TEST_USERS.userB,
						organizationId: null,
						authType: "NONE",
						enabled: true,
					},
				})
			).id;

			// User B's personal config should not be visible to User A
			const config = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.mCPConfig.findUnique({
						where: { id: userBPersonalConfig },
					}),
			);

			// RLS should block access
			expect(config).toBeNull();

			// Cleanup
			await db.mCPConfig.delete({ where: { id: userBPersonalConfig } });
		});

		it("should allow User A to read their org-scoped config in Org A", async () => {
			const config = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) => tx.mCPConfig.findUnique({ where: { id: orgAConfigA } }),
			);

			expect(config).not.toBeNull();
			expect(config?.id).toBe(orgAConfigA);
		});

		it("should NOT allow User A to read User B's org-scoped config in Org A", async () => {
			// User B's config in Org A should not be visible to User A
			const config = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) => tx.mCPConfig.findUnique({ where: { id: orgAConfigB } }),
			);

			// Per-user isolation should block this
			expect(config).toBeNull();
		});

		it("should NOT allow User A to read Org B's config when in Org A context", async () => {
			// Org B's config should not be visible
			const config = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) => tx.mCPConfig.findUnique({ where: { id: orgBConfigA } }),
			);

			// Different organization should be blocked
			expect(config).toBeNull();
		});

		it("should block access when no tenant context is set", async () => {
			// No configs should be visible without tenant context
			const config = await asRlsRole({ type: "none" }, (tx) =>
				tx.mCPConfig.findUnique({ where: { id: personalConfigA } }),
			);

			expect(config).toBeNull();
		});
	});

	describe("AiChat RLS Isolation (per_user_within_org)", () => {
		let personalChatA: string;
		let personalChatB: string;
		let orgChatAOwnedByA: string;
		let orgChatAOwnedByB: string;
		let orgChatBOwnedByA: string;

		beforeAll(async () => {
			personalChatA = (
				await db.aiChat.create({
					data: {
						userId: TEST_USERS.userA,
						organizationId: null,
						title: "Personal A",
						messages: [],
					},
				})
			).id;
			personalChatB = (
				await db.aiChat.create({
					data: {
						userId: TEST_USERS.userB,
						organizationId: null,
						title: "Personal B",
						messages: [],
					},
				})
			).id;
			orgChatAOwnedByA = (
				await db.aiChat.create({
					data: {
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgA,
						title: "Org A / A",
						messages: [],
					},
				})
			).id;
			orgChatAOwnedByB = (
				await db.aiChat.create({
					data: {
						userId: TEST_USERS.userB,
						organizationId: TEST_ORGS.orgA,
						title: "Org A / B",
						messages: [],
					},
				})
			).id;
			orgChatBOwnedByA = (
				await db.aiChat.create({
					data: {
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgB,
						title: "Org B / A",
						messages: [],
					},
				})
			).id;
		});

		it("allows User A to read their personal chat", async () => {
			const chat = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) => tx.aiChat.findUnique({ where: { id: personalChatA } }),
			);
			expect(chat).not.toBeNull();
		});

		it("does NOT allow User A to see their org chat from personal context", async () => {
			const chat = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.aiChat.findUnique({ where: { id: orgChatAOwnedByA } }),
			);
			expect(chat).toBeNull();
		});

		it("allows User A to read their own org chat in Org A context", async () => {
			const chat = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.aiChat.findUnique({ where: { id: orgChatAOwnedByA } }),
			);
			expect(chat).not.toBeNull();
		});

		it("does NOT allow User A to read User B's org chat in Org A (per-user isolation)", async () => {
			const chat = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.aiChat.findUnique({ where: { id: orgChatAOwnedByB } }),
			);
			expect(chat).toBeNull();
		});

		it("does NOT allow User A to read an Org B chat while in Org A context", async () => {
			const chat = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.aiChat.findUnique({ where: { id: orgChatBOwnedByA } }),
			);
			expect(chat).toBeNull();
		});

		it("does NOT allow User A's personal chat to be visible in Org A context", async () => {
			const chat = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) => tx.aiChat.findUnique({ where: { id: personalChatA } }),
			);
			expect(chat).toBeNull();
		});

		it("does NOT allow User A to read User B's personal chat (per-user personal isolation)", async () => {
			const chat = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) => tx.aiChat.findUnique({ where: { id: personalChatB } }),
			);
			expect(chat).toBeNull();
		});

		it("prevents User A from creating a personal chat attributed to User B (WITH CHECK userId)", async () => {
			await expect(
				asRlsRole(
					{
						type: "personal",
						tenantId: TEST_USERS.userA,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.aiChat.create({
							data: {
								userId: TEST_USERS.userB,
								organizationId: null,
								title: "Wrong user personal",
								messages: [],
							},
						}),
				),
			).rejects.toThrow(/row-level security/i);
		});

		it("prevents User A from creating an org chat attributed to User B (WITH CHECK userId)", async () => {
			await expect(
				asRlsRole(
					{
						type: "organization",
						tenantId: TEST_ORGS.orgA,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.aiChat.create({
							data: {
								userId: TEST_USERS.userB,
								organizationId: TEST_ORGS.orgA,
								title: "Wrong user org",
								messages: [],
							},
						}),
				),
			).rejects.toThrow(/row-level security/i);
		});

		it("prevents creating an org-scoped chat from personal context (WITH CHECK)", async () => {
			await expect(
				asRlsRole(
					{
						type: "personal",
						tenantId: TEST_USERS.userA,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.aiChat.create({
							data: {
								userId: TEST_USERS.userA,
								organizationId: TEST_ORGS.orgA,
								title: "Blocked",
								messages: [],
							},
						}),
				),
			).rejects.toThrow(/row-level security/i);
		});

		it("allows User A to create their own org chat in Org A context", async () => {
			const created = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.aiChat.create({
						data: {
							userId: TEST_USERS.userA,
							organizationId: TEST_ORGS.orgA,
							title: "Allowed",
							messages: [],
						},
					}),
			);
			expect(created.organizationId).toBe(TEST_ORGS.orgA);
			await db.aiChat.delete({ where: { id: created.id } });
		});
	});

	describe("DailyBriefReleaseNoteExclusion RLS Isolation", () => {
		// Same `user_owned` policy shape as MCPConfig above: organization reads
		// filter on organizationId only (any org member sees every org row for
		// their project); personal reads additionally require userId to match
		// the row's owner. Every exclusion row belongs to a Project, so each
		// fixture gets its own project scoped to the same tenant.
		let personalProjectA: string;
		let personalProjectB: string;
		let orgAProject: string;
		let orgBProject: string;

		let personalExclusionA: string;
		let personalExclusionB: string;
		let orgAExclusion: string;
		let orgBExclusion: string;

		beforeAll(async () => {
			personalProjectA = (
				await db.project.create({
					data: {
						name: "RLS Personal Project A",
						userId: TEST_USERS.userA,
					},
				})
			).id;
			personalProjectB = (
				await db.project.create({
					data: {
						name: "RLS Personal Project B",
						userId: TEST_USERS.userB,
					},
				})
			).id;
			orgAProject = (
				await db.project.create({
					data: {
						name: "RLS Org A Project",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgA,
					},
				})
			).id;
			orgBProject = (
				await db.project.create({
					data: {
						name: "RLS Org B Project",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgB,
					},
				})
			).id;

			personalExclusionA = (
				await db.dailyBriefReleaseNoteExclusion.create({
					data: {
						projectId: personalProjectA,
						organizationId: null,
						userId: TEST_USERS.userA,
						kind: "pr",
						targetKey: "pr:acme/personal-a#1",
						repoFullName: "acme/personal-a",
						prNumber: 1,
						excludedByUserId: TEST_USERS.userA,
					},
				})
			).id;
			personalExclusionB = (
				await db.dailyBriefReleaseNoteExclusion.create({
					data: {
						projectId: personalProjectB,
						organizationId: null,
						userId: TEST_USERS.userB,
						kind: "pr",
						targetKey: "pr:acme/personal-b#1",
						repoFullName: "acme/personal-b",
						prNumber: 1,
						excludedByUserId: TEST_USERS.userB,
					},
				})
			).id;
			orgAExclusion = (
				await db.dailyBriefReleaseNoteExclusion.create({
					data: {
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						userId: TEST_USERS.userA,
						kind: "story",
						targetKey: "story:F-ORG-A",
						storyIdentifier: "F-ORG-A",
						excludedByUserId: TEST_USERS.userA,
					},
				})
			).id;
			orgBExclusion = (
				await db.dailyBriefReleaseNoteExclusion.create({
					data: {
						projectId: orgBProject,
						organizationId: TEST_ORGS.orgB,
						userId: TEST_USERS.userA,
						kind: "story",
						targetKey: "story:F-ORG-B",
						storyIdentifier: "F-ORG-B",
						excludedByUserId: TEST_USERS.userA,
					},
				})
			).id;
		});

		it("should allow User A to read their personal exclusion", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: personalExclusionA },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(personalExclusionA);
		});

		it("should NOT allow User A to read User B's personal exclusion", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: personalExclusionB },
					}),
			);

			expect(row).toBeNull();
		});

		it("should allow User A to read Org A's exclusion in Org A context", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: orgAExclusion },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgAExclusion);
		});

		it("should NOT allow User A to read Org B's exclusion when in Org A context", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: orgBExclusion },
					}),
			);

			expect(row).toBeNull();
		});

		it("should NOT allow User A's personal exclusion to be visible in Org A context", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: personalExclusionA },
					}),
			);

			expect(row).toBeNull();
		});

		it("should prevent UPDATE of Org A's exclusion from Org B context", async () => {
			const { count } = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.updateMany({
						where: { id: orgAExclusion },
						data: { reason: "blocked cross-tenant update" },
					}),
			);
			expect(count).toBe(0);

			// Confirm unchanged when read back from the correct tenant.
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: orgAExclusion },
					}),
			);
			expect(row?.reason).toBeNull();
		});

		it("should prevent DELETE of Org A's exclusion from a personal context", async () => {
			const { count } = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.deleteMany({
						where: { id: orgAExclusion },
					}),
			);
			expect(count).toBe(0);

			// Confirm the row still exists when read back from the correct tenant.
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: orgAExclusion },
					}),
			);
			expect(row).not.toBeNull();
		});

		it("should allow UPDATE within the correct tenant", async () => {
			const { count } = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.updateMany({
						where: { id: orgAExclusion },
						data: { reason: "allowed same-tenant update" },
					}),
			);
			expect(count).toBe(1);

			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: orgAExclusion },
					}),
			);
			expect(row?.reason).toBe("allowed same-tenant update");
		});

		it("should reject moving a VISIBLE Org A exclusion into Org B (user_owned WITH CHECK)", async () => {
			await expect(
				asRlsRole(
					{
						type: "organization",
						tenantId: TEST_ORGS.orgA,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.dailyBriefReleaseNoteExclusion.updateMany({
							where: { id: orgAExclusion },
							data: { organizationId: TEST_ORGS.orgB },
						}),
				),
			).rejects.toThrow(/row-level security/i);

			// Unchanged when read back from Org A.
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.dailyBriefReleaseNoteExclusion.findUnique({
						where: { id: orgAExclusion },
					}),
			);
			expect(row?.organizationId).toBe(TEST_ORGS.orgA);
		});
	});

	describe("Publishing Suite RLS Isolation", () => {
		// Same `user_owned` policy shape as DailyBriefReleaseNoteExclusion above:
		// organization reads filter on organizationId only (any org member sees
		// every org row for their project). Both tables are org-scoped rows
		// belonging to a Project, so the Org A fixture gets its own org-scoped
		// project (mirrors orgAProject above). An Org B project is also created
		// so the Org B tenant is a real, populated tenant — not merely an
		// absent-row edge case — even though no row is created under it; the
		// isolation assertion below relies only on the Org B *tenant context*
		// (TEST_ORGS.orgB), not on an Org B project id.
		let orgAProject: string;

		let orgACycleId: string;
		let orgATopicId: string;
		let orgASettingsId: string;
		let personalProject: string;
		let personalCycleId: string;
		let orgADeliveryId: string;
		let personalDeliveryId: string;
		let orgADraftId: string;
		let orgAWorkingDraftId: string;
		let orgAAnalysisRevisionId: string;
		let orgADraftRevisionId: string;
		let orgAChatDeliveryId: string;
		let personalChatDeliveryId: string;

		beforeAll(async () => {
			orgAProject = (
				await db.project.create({
					data: {
						name: "RLS Publishing Suite Org A Project",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgA,
					},
				})
			).id;
			await db.project.create({
				data: {
					name: "RLS Publishing Suite Org B Project",
					userId: TEST_USERS.userA,
					organizationId: TEST_ORGS.orgB,
				},
			});

			orgACycleId = (
				await db.publishingSuggestionCycle.create({
					data: {
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						status: "READY",
						actorUserId: TEST_USERS.userA,
						coveredThrough: new Date(),
					},
				})
			).id;

			orgATopicId = (
				await db.publishingTopic.create({
					data: {
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						title: "RLS isolation smoke topic",
						origin: "AI",
						dedupeKey: "rls-publishing-suite-org-a-topic",
						status: "SUGGESTION",
					},
				})
			).id;

			// Phase 2B-1 (Fizzy #1853). Both draft tables hang off the topic
			// above and carry their own denormalised tenant columns, so each
			// needs its own policy proved rather than inheriting the topic's.
			orgADraftId = (
				await db.publishingTopicDraft.create({
					data: {
						topicId: orgATopicId,
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						postType: "TWEET",
						version: 1,
						status: "READY",
					},
				})
			).id;

			orgAWorkingDraftId = (
				await db.publishingTopicWorkingDraft.create({
					data: {
						topicId: orgATopicId,
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						postType: "TWEET",
						body: "rls isolation smoke body",
					},
				})
			).id;

			// Fizzy #1851. Carries its own denormalised tenant columns (XOR),
			// same as the two draft tables above, so it needs its own policy
			// proved rather than inheriting the topic's.
			orgAAnalysisRevisionId = (
				await db.publishingTopicAnalysisRevision.create({
					data: {
						topicId: orgATopicId,
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						version: 1,
						body: "rls isolation smoke analysis body",
						sourceAnalysisVersion: 1,
					},
				})
			).id;

			// The draft-prose history table. Same reasoning as the analysis
			// revision above: its own denormalised tenant columns (XOR), so its
			// policy is proved in its own right rather than through the topic.
			orgADraftRevisionId = (
				await db.publishingTopicDraftRevision.create({
					data: {
						topicId: orgATopicId,
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						postType: "BLOG_POST",
						version: 1,
						body: "rls isolation smoke draft revision body",
						kind: "EDITED",
					},
				})
			).id;

			orgASettingsId = (
				await db.publishingSuiteSettings.create({
					data: {
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						createdByUserId: TEST_USERS.userA,
					},
				})
			).id;

			personalProject = (
				await db.project.create({
					data: {
						name: "RLS Publishing Suite Personal Project",
						userId: TEST_USERS.userA,
						organizationId: null,
					},
				})
			).id;

			personalCycleId = (
				await db.publishingSuggestionCycle.create({
					data: {
						projectId: personalProject,
						userId: TEST_USERS.userA,
						status: "READY",
						actorUserId: TEST_USERS.userA,
						coveredThrough: new Date(),
					},
				})
			).id;

			orgADeliveryId = (
				await db.publishingNotificationDelivery.create({
					data: {
						cycleId: orgACycleId,
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						recipientUserId: TEST_USERS.userA,
						channel: "IN_APP",
						status: "SENT",
						deliveredAt: new Date(),
					},
				})
			).id;

			personalDeliveryId = (
				await db.publishingNotificationDelivery.create({
					data: {
						cycleId: personalCycleId,
						projectId: personalProject,
						userId: TEST_USERS.userA,
						recipientUserId: TEST_USERS.userA,
						channel: "IN_APP",
						status: "SENT",
						deliveredAt: new Date(),
					},
				})
			).id;

			orgAChatDeliveryId = (
				await db.publishingChatDelivery.create({
					data: {
						cycleId: orgACycleId,
						projectId: orgAProject,
						organizationId: TEST_ORGS.orgA,
						platform: "SLACK",
						externalTeamId: "T-example",
						channelId: "C-example-org",
						status: "SENT",
						deliveredAt: new Date(),
					},
				})
			).id;

			personalChatDeliveryId = (
				await db.publishingChatDelivery.create({
					data: {
						cycleId: personalCycleId,
						projectId: personalProject,
						userId: TEST_USERS.userA,
						platform: "SLACK",
						externalTeamId: "T-example",
						channelId: "C-example-personal",
						status: "SENT",
						deliveredAt: new Date(),
					},
				})
			).id;
		});

		it("publishing_suggestion_cycle: Org B context cannot read Org A's cycle", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingSuggestionCycle.findUnique({
						where: { id: orgACycleId },
					}),
			);

			expect(row).toBeNull();
		});

		it("publishing_topic: Org B context cannot read Org A's topic", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopic.findUnique({
						where: { id: orgATopicId },
					}),
			);

			expect(row).toBeNull();
		});

		it("publishing_suggestion_cycle: Org A context CAN read its own cycle (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingSuggestionCycle.findUnique({
						where: { id: orgACycleId },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgACycleId);
		});

		it("publishing_topic: Org A context CAN read its own topic (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopic.findUnique({
						where: { id: orgATopicId },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgATopicId);
		});

		it("publishing_suite_settings: Org B context cannot read Org A's settings", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingSuiteSettings.findUnique({
						where: { id: orgASettingsId },
					}),
			);

			expect(row).toBeNull();
		});

		it("publishing_suite_settings: Org A context CAN read its own settings (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingSuiteSettings.findUnique({
						where: { id: orgASettingsId },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgASettingsId);
		});

		it("publishing_notification_delivery: Org B context cannot read Org A's delivery row", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingNotificationDelivery.findUnique({
						where: { id: orgADeliveryId },
					}),
			);
			expect(row).toBeNull();
		});

		it("publishing_notification_delivery: Org A context CAN read its own delivery row (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingNotificationDelivery.findUnique({
						where: { id: orgADeliveryId },
					}),
			);
			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgADeliveryId);
		});

		// Phase 2B-1 (Fizzy #1853): the two draft tables. BOTH directions on
		// BOTH tables, because a negative alone cannot tell a working policy
		// from an empty table — when the chat-delivery registration was missing,
		// its two positives already passed and only the negatives failed, and
		// that asymmetry is the whole signal. Each table is asserted in its own
		// right rather than through its parent topic: both carry denormalised
		// tenant columns, and a missing entry in `tenant-db.ts` or
		// `apply-rls-direct.ts` would leave one filtered and the other wide
		// open with nothing else in the suite noticing.

		it("publishing_topic_draft: Org B context cannot read Org A's draft", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicDraft.findUnique({
						where: { id: orgADraftId },
					}),
			);

			expect(row).toBeNull();
		});

		it("publishing_topic_draft: Org A context CAN read its own draft (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicDraft.findUnique({
						where: { id: orgADraftId },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgADraftId);
		});

		it("publishing_topic_working_draft: Org B context cannot read Org A's working draft", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicWorkingDraft.findUnique({
						where: { id: orgAWorkingDraftId },
					}),
			);

			expect(row).toBeNull();
		});

		it("publishing_topic_working_draft: Org A context CAN read its own working draft (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicWorkingDraft.findUnique({
						where: { id: orgAWorkingDraftId },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgAWorkingDraftId);
		});

		it("publishing_topic_analysis_revision: Org B context cannot read Org A's revision", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicAnalysisRevision.findUnique({
						where: { id: orgAAnalysisRevisionId },
					}),
			);

			expect(row).toBeNull();
		});

		it("publishing_topic_analysis_revision: Org A context CAN read its own revision (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicAnalysisRevision.findUnique({
						where: { id: orgAAnalysisRevisionId },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgAAnalysisRevisionId);
		});

		it("publishing_topic_draft_revision: Org B context cannot read Org A's draft revision", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicDraftRevision.findUnique({
						where: { id: orgADraftRevisionId },
					}),
			);

			expect(row).toBeNull();
		});

		it("publishing_topic_draft_revision: Org A context CAN read its own draft revision (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingTopicDraftRevision.findUnique({
						where: { id: orgADraftRevisionId },
					}),
			);

			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgADraftRevisionId);
		});

		// The recipient column is deliberately NOT a tenant column: user B is the RECIPIENT of nothing
		// here, and the policy must exclude them on the tenant `userId` alone.
		it("publishing_notification_delivery: another user's personal context cannot read a personal delivery row", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userB,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.publishingNotificationDelivery.findUnique({
						where: { id: personalDeliveryId },
					}),
			);
			expect(row).toBeNull();
		});

		it("publishing_notification_delivery: the owning personal context CAN read its delivery row (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingNotificationDelivery.findUnique({
						where: { id: personalDeliveryId },
					}),
			);
			expect(row).not.toBeNull();
			expect(row?.id).toBe(personalDeliveryId);
		});

		// The broadcast ledger has NO recipient column, so the only thing standing
		// between one tenant and another's posted-message record is the tenant XOR
		// and the user_owned policy over it. That makes both directions worth
		// pinning: a policy that filtered nothing would pass the negatives only by
		// accident of an empty table, and a policy that filtered everything would
		// pass them while breaking the product.
		it("publishing_chat_delivery: Org B context cannot read Org A's broadcast row", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingChatDelivery.findUnique({
						where: { id: orgAChatDeliveryId },
					}),
			);
			expect(row).toBeNull();
		});

		it("publishing_chat_delivery: Org A context CAN read its own broadcast row (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingChatDelivery.findUnique({
						where: { id: orgAChatDeliveryId },
					}),
			);
			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgAChatDeliveryId);
		});

		it("publishing_chat_delivery: another user's personal context cannot read a personal broadcast row", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userB,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.publishingChatDelivery.findUnique({
						where: { id: personalChatDeliveryId },
					}),
			);
			expect(row).toBeNull();
		});

		it("publishing_chat_delivery: the owning personal context CAN read its broadcast row (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.publishingChatDelivery.findUnique({
						where: { id: personalChatDeliveryId },
					}),
			);
			expect(row).not.toBeNull();
			expect(row?.id).toBe(personalChatDeliveryId);
		});
	});

	describe("CLI connection nudge RLS Isolation (Fizzy #2457)", () => {
		// Two policies in one feature, and the split is the point: the reach
		// tables report a fact about the ORGANIZATION that any member may read,
		// while a dismissal is one person's answer and must stay invisible to a
		// colleague in the same organization. Both directions are asserted for
		// each, because a policy that filtered nothing would pass the negatives
		// only by accident of an empty table.
		let orgAReachId: string;
		let orgBReachId: string;
		let dismissalOrgAUserA: string;
		let dismissalOrgAUserB: string;
		let dismissalOrgBUserA: string;

		beforeAll(async () => {
			orgAReachId = (
				await db.organizationCliReach.create({
					data: {
						organizationId: TEST_ORGS.orgA,
						credentialKind: "ORGANIZATION_API_KEY",
						// A synthetic id on purpose: the column carries no foreign
						// key because it is polymorphic across the two key tables,
						// and this fixture would not insert if that ever changed.
						credentialId: "rls-fixture-org-a-key",
					},
				})
			).id;
			orgBReachId = (
				await db.organizationCliReach.create({
					data: {
						organizationId: TEST_ORGS.orgB,
						credentialKind: "USER_API_KEY",
						credentialId: "rls-fixture-org-b-key",
					},
				})
			).id;

			await db.organizationCliFirstReach.createMany({
				data: [
					{ organizationId: TEST_ORGS.orgA },
					{ organizationId: TEST_ORGS.orgB },
				],
				skipDuplicates: true,
			});

			const now = new Date();
			dismissalOrgAUserA = (
				await db.cliConnectionPromptDismissal.create({
					data: {
						organizationId: TEST_ORGS.orgA,
						userId: TEST_USERS.userA,
						dismissedAt: now,
					},
				})
			).id;
			dismissalOrgAUserB = (
				await db.cliConnectionPromptDismissal.create({
					data: {
						organizationId: TEST_ORGS.orgA,
						userId: TEST_USERS.userB,
						dismissedAt: now,
					},
				})
			).id;
			dismissalOrgBUserA = (
				await db.cliConnectionPromptDismissal.create({
					data: {
						organizationId: TEST_ORGS.orgB,
						userId: TEST_USERS.userA,
						dismissedAt: now,
					},
				})
			).id;
		});

		afterAll(async () => {
			await db.cliConnectionPromptDismissal.deleteMany({
				where: {
					id: {
						in: [
							dismissalOrgAUserA,
							dismissalOrgAUserB,
							dismissalOrgBUserA,
						],
					},
				},
			});
			await db.organizationCliReach.deleteMany({
				where: { id: { in: [orgAReachId, orgBReachId] } },
			});
			await db.organizationCliFirstReach.deleteMany({
				where: {
					organizationId: { in: [TEST_ORGS.orgA, TEST_ORGS.orgB] },
				},
			});
		});

		it("organization_cli_reach: a member of the owning org CAN read the record", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.organizationCliReach.findUnique({
						where: { id: orgAReachId },
					}),
			);
			expect(row).not.toBeNull();
			expect(row?.id).toBe(orgAReachId);
		});

		// The credential belongs to one person; the fact belongs to the
		// organization. Reading it as a DIFFERENT member is what proves the
		// policy is org_only rather than quietly per-user.
		it("organization_cli_reach: another member of the same org CAN read it too", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.organizationCliReach.findUnique({
						where: { id: orgAReachId },
					}),
			);
			expect(row).not.toBeNull();
		});

		it("organization_cli_reach: Org B context cannot read Org A's record", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.organizationCliReach.findUnique({
						where: { id: orgAReachId },
					}),
			);
			expect(row).toBeNull();
		});

		// org_only has no personal branch at all, which is the correct shape
		// under ADR 018: there is no personal arm to route into.
		it("organization_cli_reach: a personal context reads nothing", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.organizationCliReach.findUnique({
						where: { id: orgAReachId },
					}),
			);
			expect(row).toBeNull();
		});

		it("organization_cli_first_reach: the owning org CAN read its row", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.organizationCliFirstReach.findUnique({
						where: { organizationId: TEST_ORGS.orgA },
					}),
			);
			expect(row).not.toBeNull();
		});

		// The primary key IS the tenant column here, so this also proves the
		// policy reads that column rather than an `id` the table does not have.
		it("organization_cli_first_reach: Org A context cannot read Org B's row", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.organizationCliFirstReach.findUnique({
						where: { organizationId: TEST_ORGS.orgB },
					}),
			);
			expect(row).toBeNull();
		});

		it("cli_connection_prompt_dismissal: a person CAN read their own dismissal in their org", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.cliConnectionPromptDismissal.findUnique({
						where: { id: dismissalOrgAUserA },
					}),
			);
			expect(row).not.toBeNull();
			expect(row?.id).toBe(dismissalOrgAUserA);
		});

		// The difference from the reach tables above, and the reason the two
		// policies are not interchangeable.
		it("cli_connection_prompt_dismissal: a colleague in the same org cannot read it", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.cliConnectionPromptDismissal.findUnique({
						where: { id: dismissalOrgAUserA },
					}),
			);
			expect(row).toBeNull();
			// Positive control on the same connection shape: user B's OWN row is
			// readable, so the null above is the userId predicate and not an
			// empty table or a policy that denies everything.
			const own = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.cliConnectionPromptDismissal.findUnique({
						where: { id: dismissalOrgAUserB },
					}),
			);
			expect(own).not.toBeNull();
		});

		it("cli_connection_prompt_dismissal: the same person cannot read their Org B dismissal from Org A", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.cliConnectionPromptDismissal.findUnique({
						where: { id: dismissalOrgBUserA },
					}),
			);
			expect(row).toBeNull();
		});

		// WITH CHECK, not just USING: a dismissal attributed to someone else
		// would let one member spend another's single, permanent answer.
		//
		// Deliberately the (Org B, user B) pair, which the fixture leaves empty.
		// Aiming at a pair that already has a row would be rejected by the unique
		// index before the policy was ever consulted, and the test would pass
		// while proving nothing about RLS.
		it("cli_connection_prompt_dismissal: a member cannot write a dismissal attributed to a colleague", async () => {
			await expect(
				asRlsRole(
					{
						type: "organization",
						tenantId: TEST_ORGS.orgB,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.cliConnectionPromptDismissal.create({
							data: {
								organizationId: TEST_ORGS.orgB,
								userId: TEST_USERS.userB,
								dismissedAt: new Date(),
							},
						}),
				),
			).rejects.toThrow();
		});
	});

	describe("ChatGPT plan org use RLS Isolation (Fizzy #2939)", () => {
		// One person's choice to run their work in an organization on their own
		// ChatGPT plan: a colleague in the same organization must neither read
		// it nor set it on their behalf.
		let useOrgAUserA: string;
		let useOrgAUserB: string;

		beforeAll(async () => {
			useOrgAUserA = (
				await db.chatGptPlanOrgUse.create({
					data: {
						organizationId: TEST_ORGS.orgA,
						userId: TEST_USERS.userA,
						enabled: true,
					},
				})
			).id;
			useOrgAUserB = (
				await db.chatGptPlanOrgUse.create({
					data: {
						organizationId: TEST_ORGS.orgA,
						userId: TEST_USERS.userB,
						enabled: false,
					},
				})
			).id;
		});

		afterAll(async () => {
			await db.chatGptPlanOrgUse.deleteMany({
				where: { id: { in: [useOrgAUserA, useOrgAUserB] } },
			});
		});

		it("chat_gpt_plan_org_use: a colleague in the same org cannot read it", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.chatGptPlanOrgUse.findUnique({
						where: { id: useOrgAUserA },
					}),
			);
			expect(row).toBeNull();
			// Positive control: user B's own row is readable, so the null above
			// is the userId predicate rather than a policy that denies all.
			const own = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.chatGptPlanOrgUse.findUnique({
						where: { id: useOrgAUserB },
					}),
			);
			expect(own).not.toBeNull();
		});

		it("chat_gpt_plan_org_use: a member cannot read their own row from another org", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.chatGptPlanOrgUse.findUnique({
						where: { id: useOrgAUserA },
					}),
			);
			expect(row).toBeNull();
		});

		// The (Org B, user B) pair is empty, so a rejection here is the policy's
		// WITH CHECK and not the unique index.
		it("chat_gpt_plan_org_use: a member cannot write a row attributed to a colleague", async () => {
			await expect(
				asRlsRole(
					{
						type: "organization",
						tenantId: TEST_ORGS.orgB,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.chatGptPlanOrgUse.create({
							data: {
								organizationId: TEST_ORGS.orgB,
								userId: TEST_USERS.userB,
								enabled: true,
							},
						}),
				),
			).rejects.toThrow();
		});
	});

	describe("ChatGPT plan pooling RLS Isolation (Fizzy #2770)", () => {
		// The organization's shared plan accounts and its pooling policy belong
		// to the organization: every member reads the same rows, and no other
		// tenant reads any of them.
		let orgAAccountId: string;
		let orgBAccountId: string;

		beforeAll(async () => {
			const account = (organizationId: string, subject: string) => ({
				organizationId,
				label: "Shared plan",
				connectedByUserId: TEST_USERS.userA,
				subject,
				clientId: "client",
				hostId: "host",
				encryptedAccessToken: "enc-access",
				encryptedRefreshToken: "enc-refresh",
				accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
				scopes: [],
			});
			orgAAccountId = (
				await db.chatGptPlanOrgAccount.create({
					data: account(TEST_ORGS.orgA, "rls-subject-org-a"),
				})
			).id;
			orgBAccountId = (
				await db.chatGptPlanOrgAccount.create({
					data: account(TEST_ORGS.orgB, "rls-subject-org-b"),
				})
			).id;
			await db.chatGptPlanOrgPolicy.createMany({
				data: [
					{ organizationId: TEST_ORGS.orgA },
					{ organizationId: TEST_ORGS.orgB },
				],
			});
		});

		afterAll(async () => {
			await db.chatGptPlanOrgAccount.deleteMany({
				where: { id: { in: [orgAAccountId, orgBAccountId] } },
			});
			await db.chatGptPlanOrgPolicy.deleteMany({
				where: {
					organizationId: { in: [TEST_ORGS.orgA, TEST_ORGS.orgB] },
				},
			});
		});

		// Read as a member who did NOT connect the account: proves the policy is
		// org_only rather than keyed on the connecting user.
		it("chat_gpt_plan_org_account: another member of the owning org CAN read it", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.chatGptPlanOrgAccount.findUnique({
						where: { id: orgAAccountId },
					}),
			);
			expect(row?.id).toBe(orgAAccountId);
		});

		it("chat_gpt_plan_org_account: Org B context cannot read Org A's account", async () => {
			const rows = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.chatGptPlanOrgAccount.findMany({
						where: { id: { in: [orgAAccountId, orgBAccountId] } },
						select: { id: true },
					}),
			);
			// Positive control in the same read: Org B's own account is visible.
			expect(rows.map((row) => row.id)).toEqual([orgBAccountId]);
		});

		it("chat_gpt_plan_org_account: a personal context reads nothing", async () => {
			const rows = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.chatGptPlanOrgAccount.findMany({
						where: { id: { in: [orgAAccountId, orgBAccountId] } },
					}),
			);
			expect(rows).toEqual([]);
		});

		it("chat_gpt_plan_org_account: a member cannot write an account into another org", async () => {
			await expect(
				asRlsRole(
					{
						type: "organization",
						tenantId: TEST_ORGS.orgA,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.chatGptPlanOrgAccount.create({
							data: {
								organizationId: TEST_ORGS.orgB,
								label: "Planted",
								connectedByUserId: TEST_USERS.userA,
								subject: "rls-subject-planted",
								clientId: "client",
								hostId: "host",
								encryptedAccessToken: "enc-access",
								encryptedRefreshToken: "enc-refresh",
								accessTokenExpiresAt: new Date(),
								scopes: [],
							},
						}),
				),
			).rejects.toThrow();
		});

		it("chat_gpt_plan_org_policy: only the owning org reads its policy", async () => {
			const rows = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userB,
				},
				(tx) =>
					tx.chatGptPlanOrgPolicy.findMany({
						where: {
							organizationId: {
								in: [TEST_ORGS.orgA, TEST_ORGS.orgB],
							},
						},
						select: { organizationId: true },
					}),
			);
			expect(rows.map((row) => row.organizationId)).toEqual([
				TEST_ORGS.orgA,
			]);
		});

		it("chat_gpt_plan_org_policy: a personal context reads nothing", async () => {
			const rows = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.chatGptPlanOrgPolicy.findMany({
						where: {
							organizationId: {
								in: [TEST_ORGS.orgA, TEST_ORGS.orgB],
							},
						},
					}),
			);
			expect(rows).toEqual([]);
		});
	});

	describe("Prototype run RLS Isolation (Fizzy #2611)", () => {
		// A generate-prototype run carries its own organizationId (always set,
		// ADR-018) under the user_owned policy. Both directions, since a negative
		// alone passes just as well against an empty table.
		let orgAProject: string;
		let orgARunId: string;

		beforeAll(async () => {
			orgAProject = (
				await db.project.create({
					data: {
						name: "RLS Prototype Run Org A Project",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgA,
					},
				})
			).id;
			const status = await db.projectStoryStatus.create({
				data: {
					projectId: orgAProject,
					name: "Backlog",
					color: "#94a3b8",
					order: 0,
					isDefault: true,
				},
			});
			const story = await db.userStory.create({
				data: {
					projectId: orgAProject,
					statusId: status.id,
					identifier: "RLS-PROTO-1",
					title: "Checkout redesign",
					kind: "FEATURE",
					priority: "P2_MEDIUM",
					createdById: TEST_USERS.userA,
					source: "MANUAL",
				},
			});
			orgARunId = (
				await db.prototypeRun.create({
					data: {
						organizationId: TEST_ORGS.orgA,
						userId: TEST_USERS.userA,
						projectId: orgAProject,
						storyId: story.id,
					},
				})
			).id;
		});

		afterAll(async () => {
			await db.project.deleteMany({ where: { id: orgAProject } });
		});

		it("prototype_run: Org A context CAN read its own run (positive control)", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.prototypeRun.findUnique({ where: { id: orgARunId } }),
			);
			expect(row?.id).toBe(orgARunId);
		});

		it("prototype_run: Org B context cannot read Org A's run", async () => {
			const row = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgB,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.prototypeRun.findUnique({ where: { id: orgARunId } }),
			);
			expect(row).toBeNull();
		});

		it("prototype_run: a personal context reads nothing", async () => {
			const row = await asRlsRole(
				{
					type: "personal",
					tenantId: TEST_USERS.userA,
					userId: TEST_USERS.userA,
				},
				(tx) =>
					tx.prototypeRun.findUnique({ where: { id: orgARunId } }),
			);
			expect(row).toBeNull();
		});

		it("prototype_run: Org B context cannot write a run into Org A", async () => {
			const run = await db.prototypeRun.findUniqueOrThrow({
				where: { id: orgARunId },
			});
			await expect(
				asRlsRole(
					{
						type: "organization",
						tenantId: TEST_ORGS.orgB,
						userId: TEST_USERS.userA,
					},
					(tx) =>
						tx.prototypeRun.create({
							data: {
								organizationId: TEST_ORGS.orgA,
								userId: TEST_USERS.userA,
								projectId: run.projectId,
								storyId: run.storyId,
							},
						}),
				),
			).rejects.toThrow();
		});
	});

	describe("Attachment retention minimum under RLS", () => {
		// The purge's scan-bound proof (#1749) depends on MIN() observing EVERY
		// row. `project` carries a `user_owned` policy, so under an RLS-enforcing
		// role the aggregate observes fewer rows — and a filtered minimum can only
		// come back LARGER, which narrows the nightly scan and silently skips
		// eligible rows forever. Unit mocks cannot catch that; it needs this role
		// harness. The fixture is built so the SMALLEST override lives in a tenant
		// the reading context cannot see: if RLS ever reached the aggregate, the
		// scoped answer would jump from the floor to the Org A value.
		// Deliberately the floor of the usable range rather than a loose literal:
		// the assertion below relies on nothing else in the database being able to
		// undercut it, which is only true at the minimum.
		const LOW_OVERRIDE_DAYS = MIN_ATTACHMENT_RETENTION_DAYS;
		const HIGH_OVERRIDE_DAYS = 365;

		let orgALowProject: string;
		let orgBLowProject: string;

		beforeAll(async () => {
			orgALowProject = (
				await db.project.create({
					data: {
						name: "RLS Attachment Retention Org A Project",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgA,
						attachmentRetentionDays: HIGH_OVERRIDE_DAYS,
						attachmentRetentionDaysUpdatedAt: new Date(),
					},
				})
			).id;

			// Invisible to an Org A tenant context — this is the row whose
			// disappearance would inflate the minimum.
			orgBLowProject = (
				await db.project.create({
					data: {
						name: "RLS Attachment Retention Org B Project",
						userId: TEST_USERS.userA,
						organizationId: TEST_ORGS.orgB,
						attachmentRetentionDays: LOW_OVERRIDE_DAYS,
						attachmentRetentionDaysUpdatedAt: new Date(),
					},
				})
			).id;
		});

		afterAll(async () => {
			await db.project.deleteMany({
				where: { id: { in: [orgALowProject, orgBLowProject] } },
			});
		});

		it("an RLS-scoped MIN() reads larger than the true minimum, which is why the purge must not use one", async () => {
			const unscoped = await getMinimumAttachmentRetentionOverride();

			// The fixture sits at the floor of the usable range the aggregate
			// filters on, so no other row in the database can undercut it.
			// Asserting it unconditionally proves the fixture actually landed
			// before the comparison below leans on it.
			expect(unscoped).toBe(LOW_OVERRIDE_DAYS);

			// The same aggregate, genuinely subject to RLS.
			//
			// This MUST run through the `tx` the harness supplies. `SET LOCAL
			// ROLE` binds to that transaction's connection, so calling the
			// production helper here instead — which reaches for the module-level
			// pooled `db` — would quietly run as the owner and compare the floor
			// against itself, a test that cannot fail. The project half of the
			// aggregate is enough to show the hazard; `organization` carries no
			// tenant policy.
			const scoped = await asRlsRole(
				{
					type: "organization",
					tenantId: TEST_ORGS.orgA,
					userId: TEST_USERS.userA,
				},
				async (tx) => {
					const rows = await tx.$queryRaw<{ min: number | null }[]>`
						SELECT MIN("attachmentRetentionDays")::int AS min
						FROM "project"
						WHERE "attachmentRetentionDays"
							BETWEEN ${MIN_ATTACHMENT_RETENTION_DAYS}
							AND ${MAX_ATTACHMENT_RETENTION_DAYS}`;
					return rows[0]?.min ?? null;
				},
			);

			// Org B's floor override is invisible from an Org A context, so the
			// smallest window an RLS-filtered reader can see is Org A's own 365.
			// Feeding THAT to the purge would bound the nightly scan at 365 days
			// while the 30-day tenant waits forever — the whole reason
			// getMinimumAttachmentRetentionOverride documents a BYPASSRLS
			// precondition. Asserting the exact value rather than merely "not the
			// floor" also fails loudly if the harness stopped enforcing RLS, which
			// is the state in which every assertion here would be a false pass.
			expect(scoped).toBe(HIGH_OVERRIDE_DAYS);
		});
	});
});
