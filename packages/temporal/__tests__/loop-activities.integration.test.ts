/**
 * The Fabric Loop activities against a real Postgres: the row-locked,
 * revision-guarded write of an item to its run, the unreachable flag and its
 * recovery at the same revision, decisions settled once, and cancels that
 * end the run, reconcile it, or send it to recovery.
 *
 * The workflow test also starts Temporal's time-skipping test server (the SDK
 * downloads it on first use). It registers the activities directly, scripts
 * the Loop HTTP responses and observes the mocked lifecycle dispatcher.
 * Runs with RUN_DB_INTEGRATION=1 against DATABASE_URL and skips otherwise.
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
	onTestFinished,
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
		const ref = () => ({
			codingRunId: runId,
			workflowId: WORKFLOW,
			proofRetries: true,
		});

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
					techStack: ["TypeScript"],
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
						criterionChecks: 1,
						gates: ["plan"],
						cancel: true,
						github: "app",
					},
				});
				client.submit.mockResolvedValue(item({ revision: 0 }));
				await submitLoopItem({ ...ref(), gates: ["plan"] });
				const [body, key] = client.submit.mock.calls[0] ?? [];
				expect(key).toBe(runId);
				await db.userStory.update({
					where: { id: storyId },
					data: { title: "Renamed after dispatch" },
				});
				await submitLoopItem({ ...ref(), gates: ["plan"] });
				expect(client.submit.mock.calls[1]).toEqual([body, runId]);
				await expect(
					submitLoopItem({ ...ref(), gates: [] }),
				).rejects.toThrow(/no longer matches/);
				expect(client.submit).toHaveBeenCalledTimes(2);
				const contextSnapshot = {
					version: 1,
					projectId,
					storyId,
					sources: [
						{
							kind: "stack",
							ref: "tech-stack",
							text: "TypeScript",
						},
					],
				};
				await db.codingRun.update({
					where: { id: runId },
					data: {
						promptText: JSON.stringify({
							...body,
							contextSnapshot,
						}),
					},
				});
				await expect(
					submitLoopItem({ ...ref(), gates: ["plan"] }),
				).rejects.toThrow(/Update Fabric Agents/);
				expect(client.submit).toHaveBeenCalledTimes(2);
				client.status.mockResolvedValue({
					capabilities: {
						api: 1,
						criterionChecks: 1,
						contextSnapshot: 1,
						gates: ["plan"],
						cancel: true,
						github: "app",
					},
				});
				await submitLoopItem({ ...ref(), gates: ["plan"] });
				expect(
					client.submit.mock.calls[2]?.[0].contextSnapshot,
				).toEqual(contextSnapshot);
				await db.codingRun.update({
					where: { id: runId },
					data: {
						promptText: JSON.stringify({
							...body,
							contextSnapshot: {
								...contextSnapshot,
								sources: [
									{
										kind: "decision",
										ref: "ADR-9.v1",
										text: "Withdrawn",
									},
								],
							},
						}),
					},
				});
				await expect(
					submitLoopItem({ ...ref(), gates: ["plan"] }),
				).rejects.toThrow(/references or access/);
				expect(client.submit).toHaveBeenCalledTimes(3);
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

		it("serializes meeting drafts and dismissals and requires a current excerpt and in-project target", async () => {
			const { captureMeetingDecision, dismissMeetingDecision } =
				await import("@repo/database");
			const { loopContextSources } = await import(
				"../src/lib/coding-execution/loop-context"
			);
			const meetingId = randomUUID();
			const transcriptId = randomUUID();
			onTestFinished(async () => {
				await db.architectureDecision.deleteMany({
					where: {
						projectId,
						sourceMetadata: {
							path: ["transcriptId"],
							equals: transcriptId,
						},
					},
				});
				await db.projectLinkedMeeting.deleteMany({
					where: { projectId, id: meetingId },
				});
			});
			await db.projectLinkedMeeting.create({
				data: {
					id: meetingId,
					projectId,
					joinUrl: "https://example.org/meeting",
				},
			});
			await db.projectMeetingTranscript.create({
				data: {
					id: transcriptId,
					projectId,
					organizationId: ORG_ID,
					linkedMeetingId: meetingId,
					meetingId: "example-meeting",
					transcriptId: "example-transcript",
					extractedDecisions: [
						{ text: "Export invoices" },
						{ text: "Archive invoices" },
						{ text: "Preserve dates" },
					],
				},
			});
			const data = {
				projectId,
				organizationId: ORG_ID,
				transcriptId,
				storyId,
				decisionIndex: 0,
				text: "Export invoices",
				title: "Export",
				userId: USER_ID,
				editedByName: "Example",
				sourceRevision: "a".repeat(64),
			};
			const outside = { ...data, organizationId: randomUUID() };
			expect(await captureMeetingDecision(outside)).toBeNull();
			expect(await dismissMeetingDecision(outside)).toBe(false);
			const otherProject = await db.project.create({
				data: {
					name: "Other project",
					userId: USER_ID,
					organizationId: ORG_ID,
				},
			});
			onTestFinished(async () => {
				await db.project.deleteMany({
					where: { id: otherProject.id, organizationId: ORG_ID },
				});
			});
			const status = await db.projectStoryStatus.create({
				data: {
					projectId: otherProject.id,
					name: "Backlog",
					color: "#94a3b8",
					order: 0,
					isDefault: true,
				},
			});
			const sibling = await db.userStory.create({
				data: {
					projectId: otherProject.id,
					statusId: status.id,
					identifier: "EX-2",
					title: "Other feature",
					createdById: USER_ID,
				},
			});
			expect(
				await captureMeetingDecision({ ...data, storyId: sibling.id }),
			).toBeNull();
			expect(
				await captureMeetingDecision({
					...data,
					storyId: randomUUID(),
				}),
			).toBeNull();
			expect(
				await captureMeetingDecision({ ...data, text: "Old excerpt" }),
			).toBeNull();
			const results = await Promise.all([
				captureMeetingDecision(data),
				captureMeetingDecision(data),
			]);
			expect(results.filter(Boolean)).toHaveLength(1);
			expect(results.find(Boolean)).toMatchObject({
				status: "PROPOSED",
				sourceMetadata: { workItem: { id: storyId }, transcriptId },
			});
			expect(await dismissMeetingDecision(data)).toBe(false);
			const second = {
				...data,
				decisionIndex: 1,
				text: "Archive invoices",
			};
			expect(await dismissMeetingDecision(second)).toBe(true);
			expect(await captureMeetingDecision(second)).toBeNull();
			const third = { ...data, decisionIndex: 2, text: "Preserve dates" };
			const [draft, dismissed] = await Promise.all([
				captureMeetingDecision(third),
				dismissMeetingDecision(third),
			]);
			expect(Boolean(draft)).toBe(!dismissed);
			expect(await captureMeetingDecision(third)).toBeNull();
			expect(
				(
					await loopContextSources(
						projectId,
						storyId,
						ORG_ID,
						USER_ID,
					)
				)?.map((s) => s.kind),
			).toEqual(["stack"]);
			const {
				remapMeetingDecisionDismissals,
				listMeetingDecisionCandidates,
			} = await import("@repo/database");
			const texts = [
				"Include tax",
				"Use UTC",
				"Archive invoices",
				"Export invoices",
			];
			await db.$transaction([
				remapMeetingDecisionDismissals({
					projectId,
					organizationId: ORG_ID,
					transcriptId,
					texts,
				}),
				db.projectMeetingTranscript.update({
					where: { id: transcriptId },
					data: {
						extractedDecisions: texts.map((text) => ({ text })),
					},
				}),
			]);
			const fresh = await listMeetingDecisionCandidates({
				projectId,
				organizationId: ORG_ID,
			});
			expect(fresh.map((c) => [c.alreadyConverted, c.dismissed])).toEqual(
				[
					[false, false],
					[false, false],
					[false, true],
					[true, false],
				],
			);
			expect(
				await captureMeetingDecision({ ...data, decisionIndex: 3 }),
			).toBeNull();
			const replacement = await captureMeetingDecision({
				...data,
				text: "Include tax",
			});
			expect(replacement).toBeTruthy();
			if (!replacement) {
				throw new Error("No replacement");
			}
			await db.architectureDecision.update({
				where: { id: replacement.id },
				data: { status: "ACCEPTED" },
			});
			// A deliberately pinned decision can be shared. A full set of pins
			// still cannot displace the current feature's targeted decision.
			await db.architectureDecision.createMany({
				data: Array.from({ length: 20 }, (_, index) => ({
					projectId,
					organizationId: ORG_ID,
					userId: USER_ID,
					createdById: USER_ID,
					identifier: `PIN-${index}`,
					title: "Pinned",
					decision: "Project policy",
					contextProblem: "Example",
					rationale: "Example",
					sourceKind: "meeting_decision",
					status: "ACCEPTED" as const,
					pinnedAt: new Date(),
					sourceMetadata: {
						transcriptId,
						workItem: { id: "other-story" },
					},
				})),
			});
			const refs = (
				await loopContextSources(projectId, storyId, ORG_ID, USER_ID)
			)?.map((s) => s.ref);
			expect(refs).toHaveLength(21);
			expect(refs?.[1]).toBe(`${replacement.identifier}.v1`);
			expect(refs).toContain("PIN-0.v1");
		});
		it.each(["pinned", "transcript", "linked"])(
			"stops a withdrawn %s decision before submission and sends only the fresh selection",
			async (source) => {
				const { loopContextSources } = await import(
					"../src/lib/coding-execution/loop-context"
				);
				const fromTranscript = source !== "pinned";
				const meetingId = randomUUID();
				const transcriptId = randomUUID();
				const decisionId = randomUUID();
				const otherId = randomUUID();
				// Register each cleanup before writing. Vitest runs these in
				// reverse order, including when fixture setup fails.
				if (fromTranscript) {
					onTestFinished(async () => {
						await db.projectLinkedMeeting.deleteMany({
							where: { projectId, id: meetingId },
						});
					});
					onTestFinished(async () => {
						await db.userStory.updateMany({
							where: {
								id: storyId,
								projectId,
								sourceMeetingTranscriptId: transcriptId,
							},
							data: { sourceMeetingTranscriptId: null },
						});
					});
					await db.projectLinkedMeeting.create({
						data: {
							id: meetingId,
							projectId,
							joinUrl: "https://example.org/meeting",
						},
					});
					await db.projectMeetingTranscript.create({
						data: {
							id: transcriptId,
							projectId,
							linkedMeetingId: meetingId,
							meetingId: "example-meeting",
							transcriptId: "example-transcript",
						},
					});
					await db.userStory.update({
						where: { id: storyId },
						data: { sourceMeetingTranscriptId: transcriptId },
					});
				}
				onTestFinished(async () => {
					await db.architectureDecision.deleteMany({
						where: { projectId, id: { in: [decisionId, otherId] } },
					});
				});
				const common = {
					projectId,
					organizationId: ORG_ID,
					userId: USER_ID,
					createdById: USER_ID,
					contextProblem: "Internal notes are private",
					rationale: "Keep internal notes out of exports",
					sourceKind: "meeting_decision" as const,
					status: "ACCEPTED" as const,
				};
				if (fromTranscript) {
					await db.architectureDecision.create({
						data: {
							...common,
							id: otherId,
							identifier: "ADR-002",
							title: "Different meeting",
							decision: "Unrelated content",
							sourceMetadata:
								source === "linked"
									? {
											transcriptId,
											workItem: { id: randomUUID() },
										}
									: { transcriptId: randomUUID() },
						},
					});
				}
				const decision = await db.architectureDecision.create({
					data: {
						...common,
						id: decisionId,
						identifier: "ADR-001",
						title: "Invoice export",
						decision: "Include all fields",
						...(fromTranscript
							? {
									sourceMetadata:
										source === "linked"
											? {
													transcriptId: randomUUID(),
													workItem: { id: storyId },
													originalText:
														"Private notes",
												}
											: { transcriptId },
								}
							: { pinnedAt: new Date() }),
					},
				});
				const preview = async () => {
					const sources = await loopContextSources(
						projectId,
						storyId,
						ORG_ID,
						USER_ID,
					);
					expect(sources?.map((s) => s.kind)).toEqual([
						"stack",
						"meeting-decision",
					]);
					expect(sources?.map((s) => s.ref)).not.toContain(
						"ADR-002.v1",
					);
					await db.codingRun.update({
						where: { id: runId },
						data: {
							providerSessionId: null,
							promptText: JSON.stringify({
								title: "Invoice export",
								description: "Add an export",
								criteria: ["Export invoices"],
								gates: ["plan"],
								repo: "example-org/example-repo",
								external: {
									system: "fabric",
									runId,
									projectId,
									storyId,
								},
								contextSnapshot: {
									version: 1,
									projectId,
									storyId,
									sources,
								},
							}),
						},
					});
				};
				const previous = process.env.FABRIC_LOOP_PROVIDER_ENABLED;
				process.env.FABRIC_LOOP_PROVIDER_ENABLED = "true";
				try {
					client.status.mockResolvedValue({
						capabilities: {
							api: 1,
							criterionChecks: 1,
							contextSnapshot: 1,
							gates: ["plan"],
							cancel: true,
							github: "app",
						},
					});
					client.submit.mockResolvedValue(item());
					const submit = () =>
						submitLoopItem({ ...ref(), gates: ["plan"] });
					await preview();
					await db.architectureDecision.update({
						where: { id: decision.id },
						data: fromTranscript
							? { status: "PROPOSED" }
							: { pinnedAt: null },
					});
					await expect(submit()).rejects.toThrow(
						/references or access/,
					);
					await db.architectureDecision.update({
						where: { id: decision.id },
						data: {
							...(fromTranscript
								? { status: "ACCEPTED" as const }
								: { pinnedAt: new Date() }),
							decision: "Omit internal notes",
							currentVersion: 2,
						},
					});
					await expect(submit()).rejects.toThrow(
						/references or access/,
					);
					expect(client.submit).not.toHaveBeenCalled();
					expect((await runRow()).providerSessionId).toBeNull();
					await preview();
					await submit();
					expect(client.submit).toHaveBeenCalledTimes(1);
					expect(
						client.submit.mock.calls[0]?.[0].contextSnapshot
							.sources,
					).toEqual([
						{
							kind: "stack",
							ref: "tech-stack",
							text: "TypeScript",
						},
						{
							kind: "meeting-decision",
							ref: "ADR-001.v2",
							text: "Invoice export\nOmit internal notes",
						},
					]);
				} finally {
					if (previous === undefined) {
						delete process.env.FABRIC_LOOP_PROVIDER_ENABLED;
					} else {
						process.env.FABRIC_LOOP_PROVIDER_ENABLED = previous;
					}
				}
			},
		);

		it("requires matching proof and a PR before a new automatic run can complete", async () => {
			const promptText = JSON.stringify({
				repo: "example-org/example-repo",
				title: "Report",
				description: "Export a report",
				criteria: ["Exports"],
				gates: [],
				external: { system: "fabric", runId, projectId, storyId },
			});
			await db.codingRun.update({
				where: { id: runId },
				data: { promptText },
			});
			const head = "a".repeat(40);
			const done = {
				state: "done",
				external: { system: "fabric", runId, projectId, storyId },
				criteria: [
					{
						id: "AC-1",
						text: "Exports",
						checks: [
							{
								command: "bun test",
								cwd: ".",
								timeoutSeconds: 60,
							},
						],
					},
				],
			};
			const pullRequest = {
				number: 1,
				url: "https://github.com/example-org/example-repo/pull/1",
				head,
			};
			const evidence = {
				v: 1,
				head,
				criteria: [
					{ id: "AC-1", status: "verified", checks: [{ ok: true }] },
				],
				summary: { verified: 1, total: 1 },
				tests: [],
				checks: [],
				requirements: [],
				findings: [],
			};
			for (const [revision, extra] of [
				{},
				{ pullRequest },
				{ pullRequest: { ...pullRequest, number: 0 }, evidence },
				{
					pullRequest,
					evidence,
					external: { ...done.external, runId: "other" },
				},
				{ pullRequest, evidence, gates: ["plan"] },
				{
					pullRequest,
					evidence: { ...evidence, head: "b".repeat(40) },
				},
				{
					pullRequest,
					evidence: {
						...evidence,
						criteria: [{ id: "AC-1", status: "judged" }],
					},
				},
			].entries()) {
				await applyLoopItem(
					ref(),
					item({ ...done, revision, ...extra }),
				);
				expect((await runRow()).status).toBe("AWAITING_REVIEW");
			}
			// A full read can restore proof at the same revision as a partial response.
			client.read
				.mockResolvedValueOnce(
					item({ ...done, revision: 6, pullRequest }),
				)
				.mockResolvedValueOnce(
					item({ ...done, revision: 6, pullRequest, evidence }),
				);
			await expect(readLoopItem(ref())).resolves.toMatchObject({
				deliveryPending: true,
			});
			await expect(readLoopItem(ref())).resolves.not.toHaveProperty(
				"deliveryPending",
			);
			expect((await runRow()).status).toBe("COMPLETED");
			vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "true");
			try {
				await expect(
					submitLoopItem({ ...ref(), gates: [] }),
				).resolves.toMatchObject({ state: "done", terminal: true });
				expect(client.submit).not.toHaveBeenCalled();
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it("closes a run with missing delivery proof when an older workflow cannot retry", async () => {
			await db.codingRun.update({
				where: { id: runId },
				data: { promptText: "{}" },
			});
			client.read.mockResolvedValueOnce(
				item({ state: "done", revision: 1 }),
			);
			await readLoopItem({ codingRunId: runId, workflowId: WORKFLOW });
			expect((await runRow()).status).toBe("FAILED");
		});
		it("retains the submitted item when fetching its terminal evidence fails", async () => {
			vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "true");
			try {
				await db.codingRun.update({
					where: { id: runId },
					data: { providerSessionId: null },
				});
				client.status.mockResolvedValue({
					capabilities: {
						api: 1,
						criterionChecks: 1,
						gates: ["plan"],
						cancel: true,
						github: "app",
					},
				});
				client.submit.mockResolvedValue(
					item({ state: "done", revision: 1 }),
				);
				client.read.mockRejectedValueOnce(new LoopItemUnavailable());
				await expect(
					submitLoopItem({ ...ref(), gates: [] }),
				).resolves.toMatchObject({ deliveryPending: true });
				expect((await runRow()).providerSessionId).toBe("item-1");
			} finally {
				vi.unstubAllEnvs();
			}
		});
		it("does not replace the pinned session with another item", async () => {
			await expect(
				applyLoopItem(ref(), item({ id: "other", revision: 5 })),
			).rejects.toThrow(/different item/);
			expect((await runRow()).providerSessionId).toBe("item-1");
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
			const recovery = {
				executionId: "attempt",
				role: "planner",
				heartbeatAt: 2,
				fallback: true,
			};
			await applyLoopItem(
				ref(),
				item({ revision: 1, evidence, recovery }),
			);
			const before = await runRow();
			for (const heartbeatAt of [2, 1, null, 3]) {
				const result = await applyLoopItem(
					ref(),
					item({
						revision: 1,
						recovery: { ...recovery, heartbeatAt },
					}),
				);
				expect(result.written).toBe(heartbeatAt === 3);
			}
			expect(await runRow()).toMatchObject({
				status: before.status,
				lastError: before.lastError,
				loopEvidence: before.loopEvidence,
			});
			expect((await runRow()).loopEvidence).toMatchObject({
				summary: { verified: 1, total: 1 },
			});
			await applyLoopItem(ref(), item({ revision: 2 }));
			expect(await snapshot()).toMatchObject({
				recovery: { ...recovery, heartbeatAt: 3 },
			});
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

		it("fills a missing retry after a draft lease expires at the same revision without replaying other fields", async () => {
			const waiting = {
				state: "checking",
				waitingFor: "CI is still running",
				revision: 2,
			};
			const recovery = {
				executionId: "attempt",
				role: "builder",
				heartbeatAt: 3,
				fallback: false,
			};
			await applyLoopItem(ref(), item({ ...waiting, recovery }));
			const retry = item({
				...waiting,
				nextCheckAt: 180000,
				recovery: { ...recovery, heartbeatAt: 1 },
			});
			expect(
				(
					await applyLoopItem(ref(), {
						...retry,
						waitingFor: "another wait",
					})
				).written,
			).toBe(false);
			expect((await applyLoopItem(ref(), retry)).written).toBe(true);
			expect((await applyLoopItem(ref(), retry)).written).toBe(false);
			await applyLoopItem(
				ref(),
				item({ ...waiting, nextCheckAt: 120000 }),
			);
			await applyLoopItem(ref(), item(waiting));
			expect(await snapshot()).toMatchObject({
				...waiting,
				recovery,
				nextCheckAt: 180000,
			});
		});

		it("keeps the current CI deadline through delayed reads and clears it on progress", async () => {
			const waiting = {
				state: "checking",
				waitingFor: "CI has not started",
			};
			await applyLoopItem(
				ref(),
				item({ ...waiting, revision: 7, nextCheckAt: 180000 }),
			);
			await applyLoopItem(
				ref(),
				item({ ...waiting, revision: 6, nextCheckAt: 120000 }),
			);
			expect(await snapshot()).toMatchObject({
				...waiting,
				nextCheckAt: 180000,
			});
			await applyLoopItem(
				ref(),
				item({ state: "reviewing", revision: 8 }),
			);
			expect(await snapshot()).not.toHaveProperty("nextCheckAt");
		});

		it("projects role attempts and refuses older histories", async () => {
			const attempt = {
				number: 1,
				role: "planner",
				state: "succeeded",
				durationMs: 2400,
				fallback: false,
			};
			await applyLoopItem(
				ref(),
				item({ revision: 7, attempts: [attempt] }),
			);
			await applyLoopItem(ref(), item({ revision: 6, attempts: [] }));
			expect((await snapshot())?.attempts).toEqual([attempt]);
			const pending = {
				...attempt,
				role: "builder",
				state: "pending",
				durationMs: null,
			};
			await applyLoopItem(
				ref(),
				item({ revision: 7, attempts: [attempt, pending] }),
			);
			expect((await snapshot())?.attempts).toEqual([attempt, pending]);
			const running = { ...pending, state: "running", durationMs: 1500 };
			const finished = {
				...running,
				state: "succeeded",
				durationMs: 4100,
			};
			for (const entry of [running, finished, running]) {
				await applyLoopItem(
					ref(),
					item({ revision: 7, attempts: [attempt, entry] }),
				);
			}
			expect((await snapshot())?.attempts).toEqual([attempt, finished]);
			await applyLoopItem(ref(), item({ revision: 8 }));
			await applyLoopItem(
				ref(),
				item({ revision: 9, state: "cancelled" }),
			);
			expect((await snapshot())?.attempts).toEqual([attempt, finished]);
		});
		it("maps by precedence and never lets an older read overwrite a newer one", async () => {
			await applyLoopItem(
				ref(),
				item({
					revision: 4,
					checkpoint: { id: "cp", stage: "plan", since: "x" },
					pullRequest: {
						base: "a".repeat(40),
						head: "b".repeat(40),
						number: 7,
						url: "https://github.com/example-org/example-repo/pull/7",
					},
				}),
			);
			expect((await runRow()).status).toBe("AWAITING_APPROVAL");
			expect((await runRow()).pullRequestNumber).toBe(7);
			expect(await snapshot()).toMatchObject({
				base: "a".repeat(40),
				head: "b".repeat(40),
			});
			await applyLoopItem(ref(), item({ revision: 3, state: "done" }));
			expect((await runRow()).status).toBe("AWAITING_APPROVAL");
			await applyLoopItem(ref(), item({ revision: 4, state: "done" }));
			expect((await runRow()).status).toBe("AWAITING_APPROVAL");
			await applyLoopItem(
				ref(),
				item({ revision: 5, state: "needs_human", unmet: ["x"] }),
			);
			expect((await runRow()).status).toBe("AWAITING_REVIEW");
			await applyLoopItem(
				ref(),
				item({
					revision: 6,
					state: "done",
				}),
			);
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
						base: "a".repeat(40),
						head: "0123456789abcdef0123456789abcdef01234567",
					},
				}),
			);
			const row = await runRow();
			expect(row.pullRequestUrl).toBeNull();
			expect(await snapshot()).not.toHaveProperty("base");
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
					item({
						revision: 2,
						state: "done",
						pullRequest: {
							number: 7,
							url: "https://github.com/example-org/example-repo/pull/7",
						},
					}),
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

		it("drives a pinned story through Temporal, approval and delivery into Postgres", async () => {
			const { TestWorkflowEnvironment } = await import(
				"@temporalio/testing"
			);
			const { Worker } = await import("@temporalio/worker");
			const { resolve } = await import("node:path");
			const activities = await import(
				"../src/activities/coding-run/loop"
			);
			const { LoopClient, loopSubmitSnapshot } = await vi.importActual<
				typeof import("../src/lib/coding-execution/loop-client")
			>("../src/lib/coding-execution/loop-client");
			const target = await import(
				"../src/lib/coding-execution/loop-client"
			);
			const { buildLoopRequest } = await import(
				"../src/lib/coding-execution/loop-request"
			);
			const request = buildLoopRequest(
				{
					identifier: "FAB-1",
					title: "Add export",
					description: "Export to CSV",
					tasks: [],
					acceptanceCriteria: "Export rows",
				},
				{
					codingRunId: runId,
					projectId,
					storyId,
					repositoryOwner: "Example-Org",
					repositoryName: "Example-Repo",
					gates: ["plan"],
				},
			);
			if (!request.ok) {
				throw new Error(request.reason);
			}
			const pinned = loopSubmitSnapshot.parse({
				...request.body,
				contextSnapshot: {
					version: 1,
					projectId,
					storyId,
					sources: [
						{
							kind: "stack",
							ref: "tech-stack",
							text: "TypeScript",
						},
					],
				},
			});
			await db.codingRun.update({
				where: { id: runId },
				data: {
					status: "QUEUED",
					providerSessionId: null,
					promptText: JSON.stringify(pinned),
				},
			});
			const head = "b".repeat(40);
			const plan = {
				...item(),
				gates: ["plan"],
				external: pinned.external,
				checkpoint: {
					id: "cp",
					stage: "plan",
					since: new Date().toISOString(),
				},
				criteria: [
					{
						id: "AC-1",
						text: "Export rows",
						checks: [
							{
								command: "bun test",
								cwd: ".",
								timeoutSeconds: 60,
							},
						],
					},
				],
			};
			const submitted: unknown[] = [];
			const approvals: unknown[] = [];
			// Exercise the actual client parser. Only the transport, credentials and
			// downstream lifecycle notifications are stand-ins.
			const runner = new LoopClient(
				"https://loop.example.com",
				"example",
				async (url, init) => {
					if (url.endsWith("/status")) {
						return Response.json({
							capabilities: {
								api: 1,
								criterionChecks: 1,
								contextSnapshot: 1,
								gates: ["plan"],
								cancel: true,
								github: "app",
							},
						});
					}
					if (url.endsWith("/items") && init?.method === "POST") {
						submitted.push([
							new Headers(init.headers).get("Idempotency-Key"),
							JSON.parse(String(init.body)),
						]);
						return Response.json(plan, { status: 201 });
					}
					if (
						url.endsWith("/item-1/approvals") &&
						init?.method === "POST"
					) {
						approvals.push(JSON.parse(String(init.body)));
						return Response.json({
							...plan,
							checkpoint: null,
							revision: 1,
						});
					}
					if (url.endsWith("/item-1") && init?.method === "GET") {
						return Response.json(
							!approvals.length
								? plan
								: {
										...plan,
										checkpoint: null,
										state: "done",
										revision: 2,
										pullRequest: {
											number: 7,
											url: "https://github.com/example-org/example-repo/pull/7",
											head,
											base: "a".repeat(40),
										},
										attempts: [
											{
												role: "builder",
												number: 1,
												state: "succeeded",
												durationMs: 5100,
												fallback: false,
											},
										],
										evidence: {
											v: 1,
											head,
											summary: { total: 1, verified: 1 },
											criteria: [
												{
													id: "AC-1",
													status: "verified",
													checks: [{ ok: true }],
												},
											],
										},
									},
						);
					}
					return Response.json({}, { status: 404 });
				},
			);
			const { dispatchLifecycleEvent } = await import(
				"../src/lib/lifecycle-dispatcher"
			);
			vi.mocked(dispatchLifecycleEvent).mockClear();
			const env = await TestWorkflowEnvironment.createTimeSkipping();
			vi.stubEnv("FABRIC_LOOP_PROVIDER_ENABLED", "true");
			const forTarget = vi.mocked(target.LoopClient.forTarget);
			const original = forTarget.getMockImplementation();
			forTarget.mockResolvedValue(runner);
			try {
				const taskQueue = "loop-end-to-end";
				const worker = await Worker.create({
					connection: env.nativeConnection,
					taskQueue,
					workflowsPath: resolve(
						import.meta.dirname,
						"../src/workflows/loop-coding-run-workflow.ts",
					),
					activities: {
						markLoopRunStarting: activities.markLoopRunStarting,
						submitLoopItem,
						readLoopItem,
						answerLoopCheckpoint,
						settleLoopDecision,
						cancelLoopItem,
						failLoopRun: activities.failLoopRun,
						recordLoopPollError: activities.recordLoopPollError,
						recordLoopCancellationUnknown:
							activities.recordLoopCancellationUnknown,
					},
				});
				const decisionId = await worker.runUntil(async () => {
					const handle = await env.client.workflow.start(
						"loopCodingRunWorkflow",
						{
							workflowId: WORKFLOW,
							workflowExecutionTimeout: "1 minute",
							taskQueue,
							args: [
								{
									codingRunId: runId,
									organizationId: ORG_ID,
									projectId,
									storyId,
									userId: USER_ID,
									gates: ["plan"],
									deadlineMs:
										(await env.currentTimeMs()) + 86400000,
									maxDays: 1,
								},
							],
						},
					);
					await vi.waitFor(
						async () => {
							expect((await runRow()).status).toBe(
								"AWAITING_APPROVAL",
							);
						},
						{ timeout: 20000, interval: 100 },
					);
					expect(submitted).toEqual([[runId, pinned]]);
					expect(approvals).toHaveLength(0);
					const id = await decision();
					await handle.signal("loopDecision", { decisionId: id });
					expect(await handle.result()).toMatchObject({
						result: "completed",
					});
					return id;
				});
				expect(
					await db.codingRunEvent.findUniqueOrThrow({
						where: { id: loopDecisionEventId(runId, decisionId) },
					}),
				).toMatchObject({ payloadJson: { state: "sent" } });
				expect(dispatchLifecycleEvent).toHaveBeenCalledTimes(1);
				expect(dispatchLifecycleEvent).toHaveBeenCalledWith(
					expect.objectContaining({
						resource: "coding_run",
						event: "completed",
						entityId: runId,
						projectId,
					}),
				);
				expect(approvals).toEqual([
					{
						decision: "approve",
						checkpoint: "cp",
						note: "looks good",
					},
				]);
				expect(await runRow()).toMatchObject({
					status: "COMPLETED",
					pullRequestNumber: 7,
					pullRequestUrl:
						"https://github.com/example-org/example-repo/pull/7",
					lastError: null,
					providerSessionId: "item-1",
					loopEvidence: { head, summary: { verified: 1 } },
				});
				expect(await snapshot()).toMatchObject({
					head,
					base: "a".repeat(40),
					attempts: [{ role: "builder", state: "succeeded" }],
				});
			} finally {
				if (original) {
					forTarget.mockImplementation(original);
				}
				vi.unstubAllEnvs();
				await env.teardown();
			}
		}, 120000);

		it("refuses approval when a new run has no readable criteria", async () => {
			await db.codingRun.update({
				where: { id: runId },
				data: { promptText: "{}" },
			});
			const decisionId = await decision();
			await expect(
				answerLoopCheckpoint({ ...ref(), decisionId }),
			).resolves.toMatchObject({ outcome: "refused" });
			expect(client.decide).not.toHaveBeenCalled();
		});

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

		it("retains a sent decision if the follow-up evidence read fails", async () => {
			client.decide.mockResolvedValueOnce({
				outcome: "sent",
				item: item({ state: "done", revision: 9 }),
			});
			client.read.mockRejectedValueOnce(new LoopItemUnavailable());
			const decisionId = await decision();
			for (let i = 0; i < 2; i++) {
				await expect(
					answerLoopCheckpoint({ ...ref(), decisionId }),
				).resolves.toMatchObject({ outcome: "sent" });
			}
			expect(client.decide).toHaveBeenCalledTimes(1);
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
