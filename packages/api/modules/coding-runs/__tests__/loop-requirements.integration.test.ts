import { randomUUID } from "node:crypto";
import { db, Prisma } from "@repo/database";
import { buildLoopRequest } from "@repo/temporal/coding-execution";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { previewLoopContext, selectLoopContext } from "../lib/loop-context";
import { checkLoopRequirements } from "../lib/requirement-check";

const prefix = randomUUID();
const USER_ID = `${prefix}-actor`;
const OTHER_ID = `${prefix}-other`;
const ORG_ID = `${prefix}-org`;
describe.skipIf(process.env.RUN_DB_INTEGRATION !== "1")(
	"Loop requirement checks on Postgres",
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

		it("detects late edits on a reopened work item while preserving the submitted body and hiding unavailable references", async () => {
			const decision = await db.architectureDecision.create({
				data: {
					projectId,
					organizationId: ORG_ID,
					userId: USER_ID,
					createdById: USER_ID,
					title: "Export",
					decision: "Include all fields",
					contextProblem: "Private source",
					rationale: "Synthetic example",
					sourceKind: "meeting_decision",
					status: "ACCEPTED",
					pinnedAt: new Date(),
					identifier: "ADR-001",
				},
			});
			const preview = await previewLoopContext(
				projectId,
				storyId,
				ORG_ID,
				USER_ID,
			);
			const contextSnapshot = selectLoopContext(
				preview,
				{
					digest: preview.digest,
					refs: preview.sources.map((s) => s.ref),
				},
				projectId,
				storyId,
			);
			const story = await db.userStory.findUniqueOrThrow({
				where: { id: storyId },
				include: { tasks: true },
			});
			const id = randomUUID();
			const repositoryOwner = "example-org";
			const repositoryName = "example-repo";
			const request = buildLoopRequest(story, {
				codingRunId: id,
				projectId,
				storyId,
				repositoryOwner,
				repositoryName,
				gates: ["plan"],
			});
			if (!request.ok) {
				throw new Error(request.reason);
			}
			const promptText = JSON.stringify({
				...request.body,
				contextSnapshot,
			});
			const run = await db.codingRun.create({
				data: {
					id,
					projectId,
					storyId,
					organizationId: ORG_ID,
					userId: USER_ID,
					provider: "LOOP",
					status: "RUNNING",
					repositoryOwner,
					repositoryName,
					promptText,
					providerSessionId: "example-item",
					providerMetadata: {
						executionTarget: { connectionId, kind: "FABRIC_LOOP" },
					},
				},
			});
			const scope = { projectId, storyId, sessionId: "example-item" };
			const read = async () =>
				checkLoopRequirements(
					await db.codingRun.findUniqueOrThrow({ where: { id } }),
					scope,
					ORG_ID,
					USER_ID,
					{},
				);
			expect(await read()).toMatchObject({
				state: "checked",
				changed: [],
				references: [
					{ submitted: "ADR-001.v1", current: "ADR-001.v1" },
				],
			});
			await db.architectureDecision.update({
				where: { id: decision.id },
				data: { currentVersion: 2, decision: "Omit customer name" },
			});
			await db.userStory.update({
				where: { id: storyId },
				data: {
					acceptanceCriteria: "No names",
					description: "Updated brief",
				},
			});
			await db.project.update({
				where: { id: projectId },
				data: { techStack: ["TypeScript", "React"] },
			});
			await db.codingRun.update({
				where: { id },
				data: { status: "COMPLETED" },
			});
			const report = await read();
			expect(report).toMatchObject({
				changed: ["story", "criteria", "stack", "decision"],
				references: [
					{
						submitted: "ADR-001.v1",
						current: "ADR-001.v2",
						changed: true,
					},
				],
			});
			expect(JSON.stringify(report)).not.toMatch(
				/Omit customer|Include all|Updated brief|Private source/,
			);
			await db.architectureDecision.update({
				where: { id: decision.id },
				data: { deletedAt: new Date() },
			});
			const withdrawn = await read();
			expect(withdrawn).toMatchObject({
				references: [],
				missingDecision: true,
				changed: expect.arrayContaining(["decision"]),
			});
			expect(JSON.stringify(withdrawn)).not.toContain("ADR-001");
			expect(
				await db.codingRun.findUnique({ where: { id } }),
			).toMatchObject({
				promptText,
				status: "COMPLETED",
				providerSessionId: run.providerSessionId,
			});
			await db.projectRemoteAgentServer.update({
				where: { id: connectionId },
				data: { scope: "PRIVATE", userId: OTHER_ID },
			});
			await expect(read()).rejects.toMatchObject({ code: "NOT_FOUND" });
		});
	},
);
