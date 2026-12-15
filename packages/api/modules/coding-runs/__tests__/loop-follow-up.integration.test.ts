import { randomUUID } from "node:crypto";
import { db, Prisma } from "@repo/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReviewFollowUp } from "../lib/loop-follow-up";

const prefix = randomUUID();
const USER_ID = `${prefix}-actor`;
const OTHER_ID = `${prefix}-other`;
const ORG_ID = `${prefix}-org`;
describe.skipIf(process.env.RUN_DB_INTEGRATION !== "1")(
	"Loop follow-ups on Postgres",
	() => {
		let projectId = "";
		let storyId = "";
		let connectionId = "";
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
					scope: "TEAM",
					kind: "FABRIC_LOOP",
					url: "https://loop.example.com",
					credentialId: "example-credential",
					encryptedNotifySecret: "ciphertext",
				},
			});
			connectionId = server.id;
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

		it("links a team finding once across concurrent retries and refuses mismatched scope or a withdrawn finding", async () => {
			const build = {
				connectionId,
				head: "a".repeat(40),
				base: "b".repeat(40),
				revision: 4,
				number: 3,
				owner: "example-org",
				repo: "example-repo",
			};
			const detail = {
				source: "reviewer" as const,
				state: "open" as const,
				where: "export.ts:11",
				evidence: "Quote commas",
			};
			const run = await db.codingRun.create({
				data: {
					projectId,
					storyId,
					organizationId: ORG_ID,
					userId: USER_ID,
					provider: "LOOP",
					status: "PR_OPENED",
					repositoryOwner: build.owner,
					repositoryName: build.repo,
					pullRequestNumber: 3,
					pullRequestUrl:
						"https://github.com/example-org/example-repo/pull/3",
					providerMetadata: {
						executionTarget: { connectionId, kind: "FABRIC_LOOP" },
						loop: {
							head: build.head,
							base: build.base,
							revision: build.revision,
						},
					},
					loopEvidence: {
						head: build.head,
						findings: [{ ...detail, head: build.head }],
					},
				},
			});
			const input = {
				userId: USER_ID,
				organizationId: ORG_ID,
				storyId,
				projectId,
				title: "Review export",
				finding: { runId: run.id, build, ...detail },
			};
			for (const bad of [
				{ projectId: randomUUID() },
				{ storyId: randomUUID() },
				{ organizationId: randomUUID() },
				{
					finding: {
						...input.finding,
						evidence: "Different finding",
					},
				},
			]) {
				await expect(
					createReviewFollowUp({ ...input, ...bad }),
				).rejects.toThrow();
			}
			await expect(
				createReviewFollowUp({ ...input, userId: OTHER_ID }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			const results = await Promise.all([
				createReviewFollowUp(input),
				createReviewFollowUp(input),
			]);
			expect(results.filter((r) => r.created)).toHaveLength(1);
			expect(results[0].task.id).toBe(results[1].task.id);
			expect(results[0].task.description).toContain(build.head);
			expect(results[0].task.description).toContain(detail.where);
			await db.codingRun.update({
				where: { id: run.id },
				data: {
					loopEvidence: {
						head: build.head,
						findings: [{ ...detail, head: build.base }],
					},
				},
			});
			await expect(createReviewFollowUp(input)).rejects.toMatchObject({
				code: "CONFLICT",
			});
			await db.projectRemoteAgentServer.update({
				where: { id: connectionId },
				data: { scope: "PRIVATE" },
			});
			await expect(createReviewFollowUp(input)).rejects.toMatchObject({
				code: "FORBIDDEN",
			});
			expect(await db.storyTask.count({ where: { storyId } })).toBe(1);
		});
	},
);
