/**
 * The Fabric Loop activities against a real Postgres: the row-locked,
 * revision-guarded write of an item to its run, the unreachable flag and its
 * recovery at the same revision, decisions settled once, and cancels that
 * end the run, reconcile it, or send it to recovery.
 *
 * Runs with RUN_DB_INTEGRATION=1 against DATABASE_URL; skipped otherwise.
 */

import { randomUUID } from "node:crypto";
import { db, Prisma } from "@repo/database";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const client = vi.hoisted(() => ({
	read: vi.fn(),
	cancel: vi.fn(),
	decide: vi.fn(),
	status: vi.fn(),
	submit: vi.fn(),
}));
vi.mock("../src/lib/coding-execution/loop-client", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../src/lib/coding-execution/loop-client")
		>();
	return {
		...actual,
		LoopClient: { forTarget: vi.fn(async () => client) },
	};
});
vi.mock("@repo/utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/utils")>()),
	getBaseUrl: () => "https://app.example.com",
}));
vi.mock("../src/lib/lifecycle-dispatcher", () => ({
	dispatchLifecycleEvent: vi.fn(),
}));

const {
	answerLoopCheckpoint,
	applyLoopItem,
	cancelLoopItem,
	submitLoopItem,
	loopDecisionEventId,
	markLoopUnreachable,
	readLoopItem,
	settleLoopDecision,
} = await import("../src/activities/coding-run/loop");
const { AuthError, NetworkError } = await import(
	"../src/lib/coding-execution/errors"
);
const { LoopItemUnavailable } = await import(
	"../src/lib/coding-execution/loop-client"
);
const { reconcileFinishedLoopItem } = await import(
	"../src/lib/coding-execution/loop-run-state"
);

const prefix = `loop-act-${randomUUID()}`;
const USER_ID = `${prefix}-user`;
const OTHER_ID = `${prefix}-other`;
const ORG_ID = `${prefix}-org`;
const WORKFLOW = "wf-loop";

const item = (over: Record<string, unknown> = {}) => ({
	id: "item-1",
	title: "Example",
	repo: "example-org/example-repo",
	state: "planned" as const,
	revision: 0,
	checkpoint: null,
	pullRequest: null,
	...over,
});

describe.skipIf(process.env.RUN_DB_INTEGRATION !== "1")(
	"Fabric Loop activities (real Postgres)",
	() => {
		let projectId = "";
		let storyId = "";
		let connectionId = "";
		let runId = "";
		let seq = 0;
		const ref = () => ({ codingRunId: runId, workflowId: WORKFLOW });

		beforeAll(async () => {
			const now = new Date();
			for (const id of [USER_ID, OTHER_ID]) {
				await db.$executeRaw(Prisma.sql`
					INSERT INTO "user" (id, name, email, "emailVerified", "onboardingComplete", "createdAt", "updatedAt")
					VALUES (${id}, ${"Loop Test User"}, ${`${id}@example.com`}, true, false, ${now}, ${now})
				`);
			}
			await db.$executeRaw(Prisma.sql`
				INSERT INTO "organization" (id, name, slug, "createdAt")
				VALUES (${ORG_ID}, ${"Loop Test Org"}, ${ORG_ID}, ${now})
			`);
			for (const [id, role] of [
				[USER_ID, "owner"],
				[OTHER_ID, "member"],
			]) {
				await db.$executeRaw(Prisma.sql`
					INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt")
					VALUES (${`${id}-m`}, ${ORG_ID}, ${id}, ${role}, ${now})
				`);
			}
			const project = await db.project.create({
				data: {
					name: "Loop Test",
					userId: USER_ID,
					organizationId: ORG_ID,
				},
			});
			projectId = project.id;
			const status = await db.projectStoryStatus.create({
				data: {
					projectId,
					name: "Backlog",
					color: "#94a3b8",
					order: 0,
					isDefault: true,
				},
			});
			const story = await db.userStory.create({
				data: {
					projectId,
					statusId: status.id,
					identifier: "FAB-1",
					title: "Add export",
					createdById: USER_ID,
				},
			});
			storyId = story.id;
			const server = await db.projectRemoteAgentServer.create({
				data: {
					projectId,
					userId: USER_ID,
					name: "Loop",
					scope: "PRIVATE",
					kind: "FABRIC_LOOP",
					url: "https://loop.example.com",
					credentialId: "example-credential",
					encryptedNotifySecret: "ciphertext",
				},
			});
			connectionId = server.id;
		});

		beforeEach(async () => {
			for (const fn of Object.values(client)) {
				fn.mockReset();
			}
			// One active run per story: close the last test's.
			await db.codingRun.updateMany({
				where: { storyId },
				data: { status: "CANCELLED" },
			});
			const run = await db.codingRun.create({
				data: {
					projectId,
					storyId,
					userId: USER_ID,
					organizationId: ORG_ID,
					provider: "LOOP",
					status: "RUNNING",
					workflowId: WORKFLOW,
					repositoryOwner: "Example-Org",
					repositoryName: "Example-Repo",
					providerSessionId: seq++ === 0 ? null : "item-1",
					providerMetadata: {
						executionTarget: {
							kind: "FABRIC_LOOP",
							connectionId,
							url: "https://loop.example.com",
							projectId,
							organizationId: ORG_ID,
							userId: USER_ID,
						},
					},
				},
			});
			runId = run.id;
		});

		afterAll(async () => {
			if (projectId) {
				await db.project.deleteMany({ where: { id: projectId } });
			}
			await db.$executeRaw(
				Prisma.sql`DELETE FROM "member" WHERE "organizationId" = ${ORG_ID}`,
			);
			await db.$executeRaw(
				Prisma.sql`DELETE FROM "organization" WHERE id = ${ORG_ID}`,
			);
			await db.$executeRaw(
				Prisma.sql`DELETE FROM "user" WHERE id IN (${USER_ID}, ${OTHER_ID})`,
			);
		});

		const runRow = () =>
			db.codingRun.findUniqueOrThrow({ where: { id: runId } });
		const snapshot = async () =>
			(
				(await runRow()).providerMetadata as {
					loop?: Record<string, unknown>;
				}
			).loop;

		it("submits the story with a link back to it in Fabric", async () => {
			process.env.FABRIC_LOOP_PROVIDER_ENABLED = "true";
			try {
				client.status.mockResolvedValue({
					capabilities: {
						api: 1,
						gates: ["plan"],
						cancel: true,
						github: "app",
					},
				});
				client.submit.mockResolvedValue(item({ revision: 0 }));
				await submitLoopItem({ ...ref(), gates: ["plan"] });
				const [body, key] = client.submit.mock.calls[0] ?? [];
				expect(key).toBe(runId);
				expect(body.external).toEqual({
					system: "fabric",
					runId,
					storyId,
					projectId,
					url: `https://app.example.com/app/${ORG_ID}/projects/${projectId}?tab=stories&storyId=${storyId}`,
				});
			} finally {
				delete process.env.FABRIC_LOOP_PROVIDER_ENABLED;
			}
		});

		it("writes a new item's first revision, 0, and keeps the pinned target", async () => {
			await applyLoopItem(ref(), item({ revision: 0 }));
			const row = await runRow();
			expect(row.status).toBe("RUNNING");
			expect(await snapshot()).toMatchObject({
				itemId: "item-1",
				revision: 0,
			});
			expect(
				(row.providerMetadata as { executionTarget: unknown })
					.executionTarget,
			).toMatchObject({ connectionId });
		});

		it("keeps the evidence a read carried, and keeps it through a read without it", async () => {
			const evidence = {
				v: 1 as const,
				head: "abc",
				criteria: [{ id: "AC-1", status: "verified" as const }],
				requirements: [],
				tests: [],
				checks: [],
				findings: [],
				summary: { verified: 1, total: 1 },
			};
			await applyLoopItem(ref(), item({ revision: 1, evidence }));
			expect((await runRow()).loopEvidence).toMatchObject({
				summary: { verified: 1, total: 1 },
			});
			await applyLoopItem(ref(), item({ revision: 2 }));
			expect((await runRow()).loopEvidence).toMatchObject({
				summary: { verified: 1, total: 1 },
			});
		});

		it("never lets an older read's evidence replace a newer one's, and writes it on a same-revision read after an outage", async () => {
			const evidence = (verified: number) => ({
				v: 1 as const,
				head: "abc",
				criteria: [
					{
						id: "AC-1",
						status: verified
							? ("verified" as const)
							: ("claimed" as const),
					},
				],
				requirements: [],
				tests: [],
				checks: [],
				findings: [],
				summary: { verified, total: 1 },
			});
			await applyLoopItem(
				ref(),
				item({ revision: 5, evidence: evidence(1) }),
			);
			await applyLoopItem(
				ref(),
				item({ revision: 4, evidence: evidence(0) }),
			);
			expect((await runRow()).loopEvidence).toMatchObject({
				summary: { verified: 1 },
			});
			// unreachable, then read again at the same revision: the read is written, its evidence with it
			await markLoopUnreachable(ref(), "502");
			await applyLoopItem(
				ref(),
				item({ revision: 5, evidence: evidence(0) }),
			);
			expect(await snapshot()).toMatchObject({ unreachable: false });
			expect((await runRow()).loopEvidence).toMatchObject({
				summary: { verified: 0 },
			});
		});

		it("maps by precedence and never lets an older read overwrite a newer one", async () => {
			await applyLoopItem(
				ref(),
				item({
					revision: 4,
					checkpoint: { id: "cp", stage: "plan", since: "x" },
					pullRequest: {
						number: 7,
						url: "https://github.com/example-org/example-repo/pull/7",
					},
				}),
			);
			expect((await runRow()).status).toBe("AWAITING_APPROVAL");
			expect((await runRow()).pullRequestNumber).toBe(7);
			await applyLoopItem(ref(), item({ revision: 3, state: "done" }));
			expect((await runRow()).status).toBe("AWAITING_APPROVAL");
			await applyLoopItem(ref(), item({ revision: 4, state: "done" }));
			expect((await runRow()).status).toBe("AWAITING_APPROVAL");
			await applyLoopItem(
				ref(),
				item({ revision: 5, state: "needs_human", unmet: ["x"] }),
			);
			expect((await runRow()).status).toBe("AWAITING_REVIEW");
			await applyLoopItem(ref(), item({ revision: 6, state: "done" }));
			expect((await runRow()).status).toBe("COMPLETED");
			await applyLoopItem(ref(), item({ revision: 7, state: "planned" }));
			expect((await runRow()).status).toBe("COMPLETED");
		});

		it("refuses another repository's pull request", async () => {
			await applyLoopItem(
				ref(),
				item({
					revision: 1,
					pullRequest: {
						number: 7,
						url: "https://github.com/someone-else/example-repo/pull/7",
						head: "0123456789abcdef0123456789abcdef01234567",
					},
				}),
			);
			const row = await runRow();
			expect(row.pullRequestUrl).toBeNull();
			expect(row.status).toBe("RUNNING");
			expect(
				(row.providerMetadata as { loop: { head: unknown } }).loop.head,
			).toBeNull();
		});

		it("counts a refused cancel as finished only when the item finished the run", async () => {
			expect(await reconcileFinishedLoopItem(ref(), null)).toBe(false);
			expect(
				await reconcileFinishedLoopItem(
					ref(),
					item({ revision: 1, state: "merging" }),
				),
			).toBe(false);
			expect((await runRow()).status).not.toBe("COMPLETED");
			expect(
				await reconcileFinishedLoopItem(
					ref(),
					item({ revision: 2, state: "done" }),
				),
			).toBe(true);
			expect((await runRow()).status).toBe("COMPLETED");
		});

		it("ignores a write from another workflow", async () => {
			await applyLoopItem(
				{ codingRunId: runId, workflowId: "someone-else" },
				item({ revision: 1, state: "done" }),
			);
			expect((await runRow()).status).toBe("RUNNING");
		});

		it("flags an unreachable run once, and a good read at the same revision restores the wait for approval", async () => {
			const waiting = item({
				revision: 3,
				checkpoint: { id: "cp", stage: "plan", since: "x" },
			});
			await applyLoopItem(ref(), waiting);
			await markLoopUnreachable(ref(), "401");
			await markLoopUnreachable(ref(), "401 again");
			expect((await runRow()).status).toBe("AWAITING_REVIEW");
			expect(await snapshot()).toMatchObject({ unreachable: true });
			const events = await db.codingRunEvent.findMany({
				where: { codingRunId: runId, eventType: "loop_unreachable" },
			});
			expect(events).toHaveLength(1);

			expect((await runRow()).lastError).not.toBeNull();
			await applyLoopItem(ref(), waiting);
			expect((await runRow()).status).toBe("AWAITING_APPROVAL");
			expect((await runRow()).lastError).toBeNull();
			expect(await snapshot()).toMatchObject({ unreachable: false });

			// A second outage is a second event.
			await markLoopUnreachable(ref(), "404");
			expect(
				await db.codingRunEvent.count({
					where: {
						codingRunId: runId,
						eventType: "loop_unreachable",
					},
				}),
			).toBe(2);
		});

		it("marks a refused read unreachable instead of failing", async () => {
			await applyLoopItem(ref(), item({ revision: 1 }));
			client.read.mockRejectedValue(new LoopItemUnavailable());
			await expect(readLoopItem(ref())).resolves.toEqual({
				unreachable: true,
			});
			client.read.mockRejectedValue(new AuthError("LOOP"));
			await expect(readLoopItem(ref())).resolves.toEqual({
				unreachable: true,
			});
			client.read.mockRejectedValue(new NetworkError("LOOP", "x", 503));
			await expect(readLoopItem(ref())).rejects.toBeInstanceOf(
				NetworkError,
			);
		});

		async function decision(over: Record<string, unknown> = {}) {
			const decisionId = randomUUID();
			await db.codingRunEvent.create({
				data: {
					id: loopDecisionEventId(runId, decisionId),
					codingRunId: runId,
					eventType: "loop_decision",
					payloadJson: {
						state: "queued",
						checkpoint: "cp",
						decision: "approve",
						note: "looks good",
						actorId: USER_ID,
						createdAt: new Date().toISOString(),
						...over,
					},
				},
			});
			return decisionId;
		}

		it("settles a decision once", async () => {
			const id = await decision();
			await expect(
				settleLoopDecision({
					codingRunId: runId,
					decisionId: id,
					outcome: "sent",
				}),
			).resolves.toBe("sent");
			await expect(
				settleLoopDecision({
					codingRunId: runId,
					decisionId: id,
					outcome: "refused",
				}),
			).resolves.toBe("sent");
		});

		it("never reaches another run's decision", async () => {
			const id = await decision();
			const other = await db.codingRun.create({
				data: {
					projectId,
					storyId,
					userId: USER_ID,
					organizationId: ORG_ID,
					provider: "LOOP",
					status: "COMPLETED",
				},
			});
			await expect(
				settleLoopDecision({
					codingRunId: other.id,
					decisionId: id,
					outcome: "sent",
				}),
			).resolves.toBe("refused");
		});

		it("sends a fresh answer, refuses a stale one and a colleague on a PRIVATE server", async () => {
			client.decide.mockResolvedValue({
				outcome: "sent",
				item: item({ revision: 9 }),
			});
			const sent = await decision();
			await expect(
				answerLoopCheckpoint({ ...ref(), decisionId: sent }),
			).resolves.toMatchObject({ outcome: "sent" });
			expect(client.decide).toHaveBeenCalledWith(
				"item-1",
				"cp",
				"approve",
				"looks good",
			);

			const old = await decision({
				createdAt: new Date(Date.now() - 16 * 60_000).toISOString(),
			});
			await expect(
				answerLoopCheckpoint({ ...ref(), decisionId: old }),
			).resolves.toEqual({ outcome: "expired" });

			for (const createdAt of [undefined, "not a date"]) {
				const unreadable = await decision({ createdAt });
				await expect(
					answerLoopCheckpoint({ ...ref(), decisionId: unreadable }),
				).resolves.toEqual({ outcome: "expired" });
			}

			const colleague = await decision({ actorId: OTHER_ID });
			await expect(
				answerLoopCheckpoint({ ...ref(), decisionId: colleague }),
			).resolves.toEqual({ outcome: "refused" });
			expect(client.decide).toHaveBeenCalledTimes(1);
		});

		it("settles an answer the Loop refuses to hear, and lets a retryable one go back to Temporal", async () => {
			client.decide.mockRejectedValue(new LoopItemUnavailable());
			const gone = await decision();
			await expect(
				answerLoopCheckpoint({ ...ref(), decisionId: gone }),
			).resolves.toEqual({ outcome: "refused" });
			client.decide.mockRejectedValue(new NetworkError("LOOP", "x", 503));
			const busy = await decision();
			await expect(
				answerLoopCheckpoint({ ...ref(), decisionId: busy }),
			).rejects.toBeInstanceOf(NetworkError);
		});

		it("cancels a run that has no item without calling the Loop", async () => {
			await db.codingRun.update({
				where: { id: runId },
				data: { providerSessionId: null },
			});
			await expect(
				cancelLoopItem({ ...ref(), outcome: { status: "CANCELLED" } }),
			).resolves.toEqual({ result: "no-item" });
			expect(client.cancel).not.toHaveBeenCalled();
			expect((await runRow()).status).toBe("CANCELLED");
		});

		it("cancels, noting a last step that may still be ending", async () => {
			client.cancel.mockResolvedValue({
				outcome: "cancelled",
				stopped: false,
				item: item({ revision: 2, state: "cancelled" }),
			});
			await cancelLoopItem({
				...ref(),
				outcome: { status: "CANCELLED" },
			});
			expect((await runRow()).status).toBe("CANCELLED");
			expect(
				await db.codingRunEvent.count({
					where: {
						codingRunId: runId,
						eventType: "cancellation_pending",
					},
				}),
			).toBe(1);
		});

		it("fails the run at the deadline with its reason", async () => {
			client.cancel.mockResolvedValue({
				outcome: "cancelled",
				stopped: true,
				item: null,
			});
			await cancelLoopItem({
				...ref(),
				outcome: {
					status: "FAILED",
					lastError: "took longer than 14 days",
				},
			});
			const row = await runRow();
			expect(row.status).toBe("FAILED");
			expect(row.lastError).toBe("took longer than 14 days");
		});

		it("reconciles a cancel the Loop refused to the finished item", async () => {
			client.cancel.mockResolvedValue({ outcome: "refused" });
			client.read.mockResolvedValue(
				item({
					revision: 8,
					state: "done",
					pullRequest: {
						number: 3,
						url: "https://github.com/example-org/example-repo/pull/3",
					},
				}),
			);
			await cancelLoopItem({
				...ref(),
				outcome: { status: "CANCELLED" },
			});
			const row = await runRow();
			expect(row.status).toBe("COMPLETED");
			expect(row.pullRequestNumber).toBe(3);
		});

		it.each([
			["a 404", () => new LoopItemUnavailable()],
			["a 401", () => new AuthError("LOOP")],
		])(
			"sends a cancel answered with %s to recovery",
			async (_label, error) => {
				client.cancel.mockRejectedValue(error());
				await expect(
					cancelLoopItem({
						...ref(),
						outcome: { status: "CANCELLED" },
					}),
				).resolves.toEqual({ result: "unknown" });
				const row = await runRow();
				expect(row.status).toBe("AWAITING_REVIEW");
				expect(
					await db.codingRunEvent.count({
						where: {
							codingRunId: runId,
							eventType: "cancellation_unknown",
						},
					}),
				).toBe(1);
			},
		);
	},
);
