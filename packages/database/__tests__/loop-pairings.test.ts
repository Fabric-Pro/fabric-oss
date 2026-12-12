import { beforeEach, expect, it, vi } from "vitest";
import {
	consumeLoopPairing,
	createLoopPairing,
	retireOpenLoopPairings,
} from "../prisma/queries/projects/loop-pairings";

const f = vi.hoisted(() => ({
	updateMany: vi.fn(),
	findUnique: vi.fn(),
	create: vi.fn(),
}));
vi.mock("../prisma/client", () => ({ db: { projectLoopPairing: f } }));
beforeEach(() => vi.clearAllMocks());

const row = {
	id: "example-pairing",
	projectId: "example-project",
	userId: "example-user",
	name: "Build",
	scope: "TEAM",
	expiresAt: new Date("2026-12-10T12:10:00Z"),
};

it("spends a code only if it is unused and unexpired, in one conditional write", async () => {
	const now = new Date("2026-12-10T12:00:00Z");
	f.updateMany.mockResolvedValue({ count: 1 });
	f.findUnique.mockResolvedValue(row);
	expect(await consumeLoopPairing("hash", now)).toEqual({
		...row,
		scope: "TEAM",
	});
	expect(f.updateMany).toHaveBeenCalledWith({
		where: { codeHash: "hash", consumedAt: null, expiresAt: { gt: now } },
		data: { consumedAt: now },
	});
});

it("gives every caller but the one that spent it nothing: used, expired, unknown, or lost the race", async () => {
	f.updateMany.mockResolvedValue({ count: 0 });
	expect(await consumeLoopPairing("hash")).toBeNull();
	expect(f.findUnique).not.toHaveBeenCalled();
	// two at once: the database answers one update with 1 and the other with 0
	f.updateMany
		.mockResolvedValueOnce({ count: 1 })
		.mockResolvedValueOnce({ count: 0 });
	f.findUnique.mockResolvedValue(row);
	const results = await Promise.all([
		consumeLoopPairing("hash"),
		consumeLoopPairing("hash"),
	]);
	expect(results.filter(Boolean)).toHaveLength(1);
});

it("reads an unknown scope as PRIVATE, never TEAM", async () => {
	f.updateMany.mockResolvedValue({ count: 1 });
	f.findUnique.mockResolvedValue({ ...row, scope: "SOMETHING" });
	expect((await consumeLoopPairing("hash"))?.scope).toBe("PRIVATE");
});

it("retires a maker's open codes for one project, and keeps only the hash of a new one", async () => {
	f.updateMany.mockResolvedValue({ count: 2 });
	const now = new Date("2026-12-10T12:00:00Z");
	expect(
		await retireOpenLoopPairings("example-project", "example-user", now),
	).toBe(2);
	expect(f.updateMany).toHaveBeenCalledWith({
		where: {
			projectId: "example-project",
			userId: "example-user",
			consumedAt: null,
		},
		data: { consumedAt: now },
	});
	f.create.mockResolvedValue({ id: "p", expiresAt: row.expiresAt });
	await createLoopPairing({
		projectId: "example-project",
		userId: "example-user",
		name: "Build",
		scope: "PRIVATE",
		codeHash: "a".repeat(64),
		expiresAt: row.expiresAt,
	});
	expect(f.create).toHaveBeenCalledWith({
		data: expect.objectContaining({ codeHash: "a".repeat(64) }),
		select: { id: true, expiresAt: true },
	});
});
