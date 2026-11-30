import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, setPrismaQueryObserver } from "../prisma/client";
import { recordAuditForPlatformArgumentRefusal } from "../prisma/queries/audit-log";
import { hasReachableDatabaseUrl } from "./_helpers/db-availability";

const suffix = `${Date.now()}-${process.pid}`;
const organizationId = `example-refusal-org-${suffix}`;
const userId = `example-refusal-user-${suffix}`;
const input = {
	action: "mcp.tool.argument_type_denied",
	organizationId,
	actor: { type: "api_key", userId },
	metadata: { toolName: "example_tool", argumentPath: "examplePath" },
} as const;

describe.skipIf(!hasReachableDatabaseUrl())(
	"platform refusal audit concurrency",
	() => {
		beforeAll(async () => {
			const now = new Date();
			await db.user.create({
				data: {
					id: userId,
					name: "Example User",
					email: `${userId}@example.com`,
					emailVerified: true,
					createdAt: now,
					updatedAt: now,
				},
			});
			await db.organization.create({
				data: {
					id: organizationId,
					name: "Example Org",
					slug: organizationId,
					createdAt: now,
				},
			});
		});

		afterAll(async () => {
			setPrismaQueryObserver(({ args, query }) => query(args));
			await db.$transaction([
				db.$executeRawUnsafe("SET LOCAL app.audit_allow_delete = 'on'"),
				db.$executeRaw`DELETE FROM "audit_log" WHERE "organizationId" = ${organizationId}`,
			]);
			await db.organization.deleteMany({ where: { id: organizationId } });
			await db.user.deleteMany({ where: { id: userId } });
		});

		it("finishes a concurrent matching refusal while the first transaction holds its lock", async () => {
			let signalEntered!: () => void;
			let release!: () => void;
			const entered = new Promise<void>((resolve) => {
				signalEntered = resolve;
			});
			const released = new Promise<void>((resolve) => {
				release = resolve;
			});
			let held = false;
			setPrismaQueryObserver(
				async ({ model, operation, args, query }) => {
					if (
						!held &&
						model === "AuditLog" &&
						operation === "findFirst"
					) {
						held = true;
						signalEntered();
						await released;
					}
					return query(args);
				},
			);
			const first = recordAuditForPlatformArgumentRefusal(input);
			try {
				await entered;
				const second = recordAuditForPlatformArgumentRefusal(input);
				await expect(
					Promise.race([
						second.then(() => "finished"),
						new Promise<string>((resolve) =>
							setTimeout(() => resolve("waiting"), 1000),
						),
					]),
				).resolves.toBe("finished");
			} finally {
				release();
				await first;
			}
			expect(
				await db.auditLog.count({
					where: { action: input.action, organizationId, userId },
				}),
			).toBe(1);
		});
	},
);
