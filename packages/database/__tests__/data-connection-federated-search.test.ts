import { expect, it, vi } from "vitest";

const { findMany, queryRaw } = vi.hoisted(() => ({
	findMany: vi.fn(async () => []),
	queryRaw: vi.fn(),
}));

vi.mock("../prisma/client", () => ({
	db: { dataConnection: { findMany }, $queryRaw: queryRaw },
}));

import {
	getFederatedGitHubSearchScope,
	getFederatedSearchConnections,
} from "../prisma/queries/data-connections";

it("selects only federated search metadata for opted-in organization providers", async () => {
	await getFederatedSearchConnections("example-org");

	expect(findMany).toHaveBeenCalledExactlyOnceWith({
		where: {
			organizationId: "example-org",
			provider: { in: ["SLACK", "GITHUB"] },
			status: { in: ["CONNECTED", "SYNCING"] },
		},
		select: {
			id: true,
			provider: true,
			name: true,
			status: true,
			organizationId: true,
			externalWorkspaceId: true,
		},
		orderBy: { createdAt: "desc" },
	});
});

it("projects only the GitHub owner for an opted-in connection in the organization", async () => {
	queryRaw.mockResolvedValue([{ owner: "example-owner" }]);
	await expect(
		getFederatedGitHubSearchScope("example-connection", "example-org"),
	).resolves.toEqual({ owner: "example-owner" });
	expect(queryRaw).toHaveBeenCalledOnce();
	const [sql, id, org] = queryRaw.mock.calls[0] ?? [];
	expect([id, org]).toEqual(["example-connection", "example-org"]);
	expect(sql.join("?").replace(/\s+/g, " ").trim()).toBe(
		`SELECT CASE WHEN jsonb_typeof(config->'owner') = 'string' THEN config->>'owner' END AS owner FROM data_connection WHERE id = ? AND "organizationId" = ? AND provider = 'GITHUB' AND status IN ('CONNECTED', 'SYNCING')`,
	);
});
