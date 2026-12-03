/**
 * Who may read and write a shared Fabric Agent session, against a real
 * Postgres.
 *
 * The unit suites check the query predicates and the policy SQL as text. These
 * cases run the policies: with a role that RLS applies to, a teammate reads a
 * session its owner shared and a private one stays hidden, and a teammate can
 * neither update nor delete the shared one.
 *
 * Runs against DATABASE_URL (RUN_DB_INTEGRATION=1) after migrations and
 * `pnpm --filter @repo/database apply:rls`.
 */

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../prisma/generated/client";
import {
	countAgentConversationsForViewer,
	getAgentConversationForViewer,
	listAgentConversationsForViewer,
	setAgentConversationVisibility,
} from "../prisma/queries/agent-conversation-sharing";
import {
	ConversationNotFoundError,
	continueConversationInNewChat,
	ParentConversationNotFoundError,
	saveConversationTurn,
	updateAgentConversation,
} from "../prisma/queries/agent-conversations";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";
import { asRlsRole, ensureRlsTestRole } from "./_helpers/rls-role";

const IDS = {
	org: "acshare-org",
	otherOrg: "acshare-other-org",
	me: "acshare-me",
	ana: "acshare-ana",
	mine: "acshare-c-mine",
	second: "acshare-c-second",
	anaPrivate: "acshare-c-ana-private",
	anaShared: "acshare-c-ana-shared",
	elsewhere: "acshare-c-elsewhere",
};
const AGENT = "fabric-workspace-assistant";
const OLDER_DATE = new Date("2026-10-01T09:00:00.000Z");
const message = (id: string, content: string) => ({
	id,
	role: "user" as const,
	content,
	timestamp: OLDER_DATE.toISOString(),
});

function client(): PrismaClient {
	return new PrismaClient({
		adapter: new PrismaPg({
			connectionString: process.env.DATABASE_URL ?? "",
		}),
	});
}

/**
 * Setup opens the first connections and writes the fixtures; on a busy machine
 * that outlasts the 10 s default for a hook.
 */
const HOOK_TIMEOUT_MS = 60_000;

/** Fixture writes and assertions; the statements under test use the shared `db`. */
const fixtures = client();

const conversationIds = Object.values(IDS).filter((id) =>
	id.startsWith("acshare-c-"),
);

describe.skipIf(!hasReachableDatabaseUrl())(
	"Shared Fabric Agent sessions (real Postgres)",
	() => {
		beforeAll(async () => {
			const now = new Date();
			for (const [id, name] of [
				[IDS.me, "Me Myself"],
				[IDS.ana, "Ana"],
			] as const) {
				await fixtures.user.upsert({
					where: { id },
					update: {},
					create: {
						id,
						name,
						email: `${id}@example.com`,
						emailVerified: true,
						createdAt: now,
						updatedAt: now,
					},
				});
			}
			for (const id of [IDS.org, IDS.otherOrg]) {
				await fixtures.organization.upsert({
					where: { id },
					update: {},
					create: { id, name: id, slug: id, createdAt: now },
				});
			}
			await ensureRlsTestRole();
		}, HOOK_TIMEOUT_MS);

		beforeEach(async () => {
			await fixtures.agentConversation.deleteMany({
				where: { parentConversationId: { in: conversationIds } },
			});
			await fixtures.agentConversation.deleteMany({
				where: { id: { in: conversationIds } },
			});
			await fixtures.agentConversation.createMany({
				data: [
					{
						id: IDS.mine,
						userId: IDS.me,
						organizationId: IDS.org,
						agentId: AGENT,
						title: "My session",
						createdAt: OLDER_DATE,
						messages: [
							{
								...message(
									"mine-question",
									"Inspect the amber lantern at 100% brightness.",
								),
								toolCalls: [
									{
										id: "tool",
										name: "example",
										args: {},
										result: "Internal tool marker",
									},
								],
							},
							{
								...message(
									"mine-answer",
									"The light will stay on.",
								),
								role: "assistant",
							},
						],
					},
					{
						id: IDS.anaPrivate,
						userId: IDS.ana,
						organizationId: IDS.org,
						agentId: AGENT,
						title: "Ana private",
						messages: [
							message(
								"private",
								"Amber lantern kept in a private closet.",
							),
						],
					},
					{
						id: IDS.anaShared,
						userId: IDS.ana,
						organizationId: IDS.org,
						agentId: AGENT,
						title: "Ana shared",
						visibility: "ORGANIZATION",
						messages: [
							message(
								"shared",
								"Amber lantern moved to the shared shelf.",
							),
						],
					},
					{
						id: IDS.elsewhere,
						userId: IDS.ana,
						organizationId: IDS.otherOrg,
						agentId: AGENT,
						title: "Ana in another organization",
						visibility: "ORGANIZATION",
						messages: [
							message(
								"elsewhere",
								"Amber lantern moved to a different organization.",
							),
						],
					},
				],
			});
		});

		afterAll(async () => {
			await fixtures.agentConversation.deleteMany({
				where: { parentConversationId: { in: conversationIds } },
			});
			await fixtures.agentConversation.deleteMany({
				where: { id: { in: conversationIds } },
			});
			await fixtures.organization.deleteMany({
				where: { id: { in: [IDS.org, IDS.otherOrg] } },
			});
			await fixtures.user.deleteMany({
				where: { id: { in: [IDS.me, IDS.ana] } },
			});
			await fixtures.$disconnect();
			const { db } = await import("../prisma/client");
			await db.$disconnect();
		}, HOOK_TIMEOUT_MS);

		describe("the queries", () => {
			const viewer = {
				userId: IDS.me,
				organizationId: IDS.org,
				agentId: AGENT,
			};
			const mine = { ...viewer, scope: "mine" as const };
			const shared = { ...viewer, scope: "shared" as const };
			const searchMine = (search: string) =>
				listAgentConversationsForViewer({
					...mine,
					search,
					includeMessageContent: true,
					limit: 50,
				});

			it("finds title-only and earlier message-only matches in existing sessions", async () => {
				expect((await searchMine("MY SESSION")).items).toMatchObject([
					{ id: IDS.mine },
				]);
				expect((await searchMine("AMBER LANTERN")).items).toMatchObject(
					[
						{
							id: IDS.mine,
							title: "My session",
							createdAt: OLDER_DATE,
						},
					],
				);
				for (const term of ["light will stay", "100% brightness"]) {
					expect((await searchMine(term)).items).toMatchObject([
						{ id: IDS.mine },
					]);
				}
				for (const term of [
					"internal tool marker",
					"not in history",
					"%_",
				]) {
					expect(await searchMine(term)).toEqual({ items: [] });
				}
				expect(
					await listAgentConversationsForViewer({
						...mine,
						search: "amber lantern",
						limit: 50,
					}),
				).toEqual({ items: [] });
			});

			it("limits content results and counts to the current organization and selected view", async () => {
				const filter = {
					...shared,
					search: "amber lantern",
					includeMessageContent: true,
					status: "ACTIVE" as const,
				};
				const result = await listAgentConversationsForViewer({
					...filter,
					limit: 50,
				});
				expect(result.items).toMatchObject([
					{ id: IDS.anaShared, isOwn: false },
				]);
				expect(await countAgentConversationsForViewer(filter)).toBe(1);
				for (const term of [
					"private closet",
					"different organization",
				]) {
					const hidden = { ...filter, search: term };
					expect(
						await listAgentConversationsForViewer({
							...hidden,
							limit: 50,
						}),
					).toEqual({ items: [] });
					expect(await countAgentConversationsForViewer(hidden)).toBe(
						0,
					);
				}
				expect(
					await countAgentConversationsForViewer({
						...filter,
						agentId: "another-agent",
					}),
				).toBe(0);
				expect(
					await countAgentConversationsForViewer({
						...filter,
						status: "ARCHIVED",
					}),
				).toBe(0);
			});

			it("pages matching sessions in pinned order and counts matches across pages", async () => {
				await fixtures.agentConversation.update({
					where: { id: IDS.mine },
					data: { pinned: true, updatedAt: OLDER_DATE },
				});
				await fixtures.agentConversation.create({
					data: {
						id: IDS.second,
						...viewer,
						title: "Amber lantern in the title",
						updatedAt: OLDER_DATE,
					},
				});
				const filter = {
					...mine,
					search: "amber lantern",
					includeMessageContent: true,
					limit: 1,
				};
				const first = await listAgentConversationsForViewer(filter);
				expect(first.items.map((item) => item.id)).toEqual([IDS.mine]);
				expect(first.nextCursor).toBeDefined();
				const second = await listAgentConversationsForViewer({
					...filter,
					cursor: first.nextCursor,
				});
				expect(second.items.map((item) => item.id)).toEqual([
					IDS.second,
				]);
				expect(second.nextCursor).toBeUndefined();
				expect(await countAgentConversationsForViewer(filter)).toBe(2);
			});

			it("matches the shared Orchestrator transcript and omits owner-only turn text", async () => {
				const replacedExecution = "acshare-replaced-execution";
				const recoveredExecution = "acshare-recovered-execution";
				const hiddenExecution = "acshare-hidden-execution";
				await fixtures.agentConversation.update({
					where: { id: IDS.anaShared },
					data: {
						messages: [
							{
								...message(
									"draft-reply",
									"A withdrawn draft marker.",
								),
								role: "assistant",
								metadata: { executionId: replacedExecution },
							},
							message(
								"unrelated-later-message",
								"Thanks for checking.",
							),
						],
						metadata: {
							mode: "orchestrator",
							executions: [
								{
									id: hiddenExecution,
									finalResponse:
										"The concealed shelf has two brackets.",
								},
							],
						},
					},
				});
				await fixtures.conversationTurn.createMany({
					data: [
						{
							executionId: replacedExecution,
							questionText: "Where is the indigo crate?",
							responseText: "The authoritative reply.",
						},
						{
							executionId: recoveredExecution,
							responseText: "Beside the cerulean window.",
						},
						{
							executionId: hiddenExecution,
							responseText: "The concealed shelf",
						},
					].map((turn, index) => ({
						...turn,
						conversationId: IDS.anaShared,
						organizationId: IDS.org,
						userId: IDS.ana,
						clientRequestKey: turn.executionId,
						generation: index + 1,
						status: "COMPLETED",
						terminalAt: OLDER_DATE,
					})),
				});
				const opened = await getAgentConversationForViewer({
					...viewer,
					id: IDS.anaShared,
				});
				expect(opened?.messages).toMatchObject([
					{ content: "The authoritative reply." },
					{ content: "Thanks for checking." },
					{ content: "Beside the cerulean window." },
				]);
				const searchAsReader = (search: string) =>
					listAgentConversationsForViewer({
						...shared,
						search,
						includeMessageContent: true,
						limit: 50,
					});

				for (const term of ["authoritative reply", "cerulean window"]) {
					expect((await searchAsReader(term)).items).toMatchObject([
						{ id: IDS.anaShared },
					]);
				}
				for (const term of [
					"indigo crate",
					"withdrawn draft marker",
					"concealed shelf",
				]) {
					expect(await searchAsReader(term)).toEqual({
						items: [],
					});
					expect(
						await countAgentConversationsForViewer({
							...shared,
							search: term,
							includeMessageContent: true,
						}),
					).toBe(0);
				}
				for (const term of ["indigo crate", "withdrawn draft marker"]) {
					const owned = await listAgentConversationsForViewer({
						...shared,
						userId: IDS.ana,
						scope: "mine",
						search: term,
						includeMessageContent: true,
						limit: 50,
					});
					expect(owned.items).toMatchObject([{ id: IDS.anaShared }]);
				}
			});

			it("persists the owner's rename on the original session and refuses other owners and tenants", async () => {
				const open = () =>
					getAgentConversationForViewer({ ...viewer, id: IDS.mine });
				const before = await open();
				expect(before?.messages).toMatchObject([
					{ id: "mine-question" },
					{ id: "mine-answer" },
				]);
				const rename = {
					id: IDS.mine,
					userId: IDS.me,
					organizationId: IDS.org,
					title: "Quarterly briefing",
				};
				await expect(
					updateAgentConversation({ ...rename, userId: IDS.ana }),
				).rejects.toThrow("access denied");
				await expect(
					updateAgentConversation({
						...rename,
						organizationId: IDS.otherOrg,
					}),
				).rejects.toThrow("access denied");
				expect(await open()).toMatchObject({
					id: IDS.mine,
					title: "My session",
				});
				await updateAgentConversation(rename);
				expect(await open()).toMatchObject({
					id: IDS.mine,
					title: rename.title,
					messages: before?.messages,
				});
				expect((await searchMine(rename.title)).items).toMatchObject([
					{ id: IDS.mine, title: rename.title },
				]);
			});

			it("lists the viewer's own sessions as mine and the organization's shared ones as shared", async () => {
				const mine = await listAgentConversationsForViewer({
					userId: IDS.me,
					organizationId: IDS.org,
					agentId: AGENT,
					scope: "mine",
					limit: 50,
				});
				const shared = await listAgentConversationsForViewer({
					userId: IDS.me,
					organizationId: IDS.org,
					agentId: AGENT,
					scope: "shared",
					limit: 50,
				});

				expect(mine.items.map((i) => i.id)).toEqual([IDS.mine]);
				expect(shared.items.map((i) => i.id)).toEqual([IDS.anaShared]);
				expect(shared.items[0]).toMatchObject({
					isOwn: false,
					owner: { id: IDS.ana, name: "Ana" },
				});
			});

			it("opens a shared session, and not a private one or another organization's", async () => {
				const open = (id: string) =>
					getAgentConversationForViewer({
						id,
						userId: IDS.me,
						organizationId: IDS.org,
					});

				expect(await open(IDS.anaShared)).toMatchObject({
					isOwn: false,
				});
				expect(await open(IDS.anaPrivate)).toBeNull();
				expect(await open(IDS.elsewhere)).toBeNull();
			});

			it("lets only the owner change who can read a session", async () => {
				await expect(
					setAgentConversationVisibility({
						id: IDS.anaPrivate,
						userId: IDS.me,
						organizationId: IDS.org,
						visibility: "ORGANIZATION",
					}),
				).rejects.toBeInstanceOf(ConversationNotFoundError);

				const shared = await setAgentConversationVisibility({
					id: IDS.mine,
					userId: IDS.me,
					organizationId: IDS.org,
					visibility: "ORGANIZATION",
				});

				expect(shared.visibility).toBe("ORGANIZATION");
			});
		});

		describe("the policy (needs apply:rls)", () => {
			const asMember = (userId: string, tenantId = IDS.org) => ({
				type: "organization" as const,
				tenantId,
				userId,
			});

			it("is installed next to the owner's policy", async () => {
				const policies = await fixtures.$queryRaw<
					Array<{ policyname: string; cmd: string }>
				>`SELECT policyname::text, cmd::text FROM pg_policies WHERE tablename = 'agent_conversation'`;

				expect(
					policies.map((p) => [p.policyname, p.cmd]),
					"run `pnpm --filter @repo/database apply:rls`",
				).toEqual(
					expect.arrayContaining([
						["tenant_isolation", "ALL"],
						["organization_shared_read", "SELECT"],
					]),
				);
			});

			it("shows a member their own sessions and the shared ones, not a private one of another member", async () => {
				const seen = await asRlsRole(asMember(IDS.me), (tx) =>
					tx.agentConversation.findMany({
						where: { id: { in: conversationIds } },
					}),
				);

				expect(seen.map((c) => c.id).sort()).toEqual(
					[IDS.mine, IDS.anaShared].sort(),
				);
			});

			it("shows nothing of the organization to a member of another one", async () => {
				const seen = await asRlsRole(
					asMember(IDS.me, IDS.otherOrg),
					(tx) =>
						tx.agentConversation.findMany({
							where: { id: { in: conversationIds } },
						}),
				);

				expect(seen.map((c) => c.id)).toEqual([IDS.elsewhere]);
			});

			it("does not let a teammate update or delete a shared session", async () => {
				const outcome = await asRlsRole(
					asMember(IDS.me),
					async (tx) => ({
						updated: await tx.agentConversation.updateMany({
							where: { id: IDS.anaShared },
							data: { title: "hijacked" },
						}),
						deleted: await tx.agentConversation.deleteMany({
							where: { id: IDS.anaShared },
						}),
					}),
				);

				expect(outcome.updated.count).toBe(0);
				expect(outcome.deleted.count).toBe(0);
				const row = await fixtures.agentConversation.findUniqueOrThrow({
					where: { id: IDS.anaShared },
				});
				expect(row.title).toBe("Ana shared");
			});

			it("still lets the owner update their shared session", async () => {
				const outcome = await asRlsRole(asMember(IDS.ana), (tx) =>
					tx.agentConversation.updateMany({
						where: { id: IDS.anaShared },
						data: { title: "renamed" },
					}),
				);

				expect(outcome.count).toBe(1);
			});

			it("lets a member read a shared session and create their own continuation of it, and refuses one in another member's name", async () => {
				const outcome = await asRlsRole(
					asMember(IDS.me),
					async (tx) => {
						const parent = await tx.agentConversation.findFirst({
							where: { id: IDS.anaShared },
						});
						const own = await tx.agentConversation.create({
							data: {
								userId: IDS.me,
								organizationId: IDS.org,
								agentId: AGENT,
								visibility: "PRIVATE",
								parentConversationId: parent?.id,
							},
						});
						return { parent, own };
					},
				);

				expect(outcome.parent?.id).toBe(IDS.anaShared);
				expect(outcome.own).toMatchObject({
					userId: IDS.me,
					parentConversationId: IDS.anaShared,
				});
				await expect(
					asRlsRole(asMember(IDS.me), (tx) =>
						tx.agentConversation.create({
							data: {
								userId: IDS.ana,
								organizationId: IDS.org,
								agentId: AGENT,
								parentConversationId: IDS.anaShared,
							},
						}),
					),
				).rejects.toThrow();
			});
		});

		describe("continuing a session in a new chat", () => {
			const continueFor = (
				parentConversationId: string,
				userId = IDS.me,
			) =>
				continueConversationInNewChat({
					userId,
					organizationId: IDS.org,
					parentConversationId,
					ownSummary: "PROGRESS SO FAR",
				});

			it("continues a shared session of another member as the caller's own private chat", async () => {
				const created = await continueFor(IDS.anaShared);

				expect(created).toMatchObject({
					userId: IDS.me,
					organizationId: IDS.org,
					visibility: "PRIVATE",
					parentConversationId: IDS.anaShared,
					title: "Ana shared (continued)",
				});
				const stored =
					await fixtures.agentConversation.findUniqueOrThrow({
						where: { id: created.id },
					});
				expect(stored.userId).toBe(IDS.me);
			});

			it("continues the caller's own session", async () => {
				const created = await continueFor(IDS.mine);

				expect(created).toMatchObject({
					userId: IDS.me,
					parentConversationId: IDS.mine,
				});
			});

			it("does not continue another member's private session or another organization's", async () => {
				await expect(
					continueFor(IDS.anaPrivate),
				).rejects.toBeInstanceOf(ParentConversationNotFoundError);
				await expect(continueFor(IDS.elsewhere)).rejects.toBeInstanceOf(
					ParentConversationNotFoundError,
				);
				expect(
					await fixtures.agentConversation.count({
						where: {
							parentConversationId: { not: null },
							userId: IDS.me,
						},
					}),
				).toBe(0);
			});
		});

		describe("saving a turn into a session", () => {
			const turn = (executionId: string) => ({
				messages: [
					{
						id: `q-${executionId}`,
						role: "user" as const,
						content: "A question from the teammate",
						timestamp: "2026-10-15T10:00:00.000Z",
					},
					{
						id: `a-${executionId}`,
						role: "assistant" as const,
						content: "An answer",
						timestamp: "2026-10-15T10:00:05.000Z",
					},
				],
				execution: { id: executionId },
			});

			const saveFor = (conversationId: string, userId: string) =>
				saveConversationTurn({
					id: conversationId,
					userId,
					organizationId: IDS.org,
					...turn(`exec-${userId}-${conversationId}`),
				});

			const storedOf = async (id: string) => {
				const row = await fixtures.agentConversation.findUniqueOrThrow({
					where: { id },
					select: { messages: true, metadata: true },
				});
				return { messages: row.messages, metadata: row.metadata };
			};

			it("refuses a teammate's turn into a session its owner shared, and writes nothing to it", async () => {
				const before = await storedOf(IDS.anaShared);

				await expect(
					saveFor(IDS.anaShared, IDS.me),
				).rejects.toBeInstanceOf(ConversationNotFoundError);

				expect(await storedOf(IDS.anaShared)).toEqual(before);
			});

			it("refuses a turn into another member's private session and into another organization's, and writes nothing to either", async () => {
				const beforePrivate = await storedOf(IDS.anaPrivate);
				const beforeElsewhere = await storedOf(IDS.elsewhere);

				await expect(
					saveFor(IDS.anaPrivate, IDS.me),
				).rejects.toBeInstanceOf(ConversationNotFoundError);
				await expect(
					saveFor(IDS.elsewhere, IDS.me),
				).rejects.toBeInstanceOf(ConversationNotFoundError);

				expect(await storedOf(IDS.anaPrivate)).toEqual(beforePrivate);
				expect(await storedOf(IDS.elsewhere)).toEqual(beforeElsewhere);
			});

			it("still saves the owner's turn into their own shared session, so the refusal above is the owner check and not a broken save", async () => {
				const saved = await saveFor(IDS.anaShared, IDS.ana);

				expect(saved.addedMessages).toBe(2);
				const { messages } = await storedOf(IDS.anaShared);
				expect(messages).toMatchObject([
					{ id: "shared" },
					{ role: "user", content: "A question from the teammate" },
					{ role: "assistant", content: "An answer" },
				]);
			});
		});
	},
);
