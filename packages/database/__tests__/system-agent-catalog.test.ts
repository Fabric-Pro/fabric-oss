import { readFileSync } from "node:fs";
import { FABRIC_AGENT_ID } from "@repo/utils/page-limits";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	ensureSystemAgentCatalog,
	seedSystemAgents,
} from "../prisma/seed-system-agents";

const catalog = vi.hoisted(() => ({
	createMany: vi.fn(),
	findMany: vi.fn(),
	findUnique: vi.fn(),
	update: vi.fn(),
}));
vi.mock("../prisma/client", () => ({ db: { registeredAgent: catalog } }));
const systemOwner = { scope: "SYSTEM", userId: null, organizationId: null };
beforeEach(() => {
	vi.resetAllMocks();
	catalog.createMany.mockResolvedValue({ count: 0 });
	catalog.findMany.mockImplementation(
		() => catalog.createMany.mock.calls[0][0].data,
	);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it("runs catalog setup independently of the legacy admin-dependent seed", async () => {
	const source = readFileSync(
		new URL("../prisma/seed.ts", import.meta.url),
		"utf8",
	);
	expect(source).toMatch(
		/async function seedAll\(\) \{[^}]*await ensureSystemAgentCatalog\(\);\s*await seedLegacyAgents\(\);/,
	);
	await ensureSystemAgentCatalog();
	expect(catalog.createMany).toHaveBeenCalledOnce();
	const { data, skipDuplicates } = catalog.createMany.mock.calls[0][0];
	expect(skipDuplicates).toBe(true);
	for (const agentId of [FABRIC_AGENT_ID, "fabric-ai"]) {
		expect(data).toContainEqual(
			expect.objectContaining({
				agentId,
				displayName: "Stella",
				scope: "SYSTEM",
				status: "ACTIVE",
				framework: "FABRIC_NATIVE",
			}),
		);
	}
	expect(catalog.update).not.toHaveBeenCalled();
});

it("checks all reserved IDs and fails if any row lacks system ownership", async () => {
	catalog.findMany.mockResolvedValueOnce([]);
	await expect(ensureSystemAgentCatalog()).rejects.toThrow(/reserved/);
	const ids = catalog.createMany.mock.calls[0][0].data.map(
		(row: { agentId: string }) => row.agentId,
	);
	expect(ids).toContain("project_document_generator");
	expect(catalog.findMany.mock.calls[0][0].where).toEqual({
		...systemOwner,
		agentId: { in: ids },
	});
	expect(catalog.update).not.toHaveBeenCalled();
});

it("repairs old labels and legacy capabilities without resetting configuration", async () => {
	catalog.findMany.mockImplementationOnce(() =>
		catalog.createMany.mock.calls[0][0].data.map(
			(row: { agentId: string }) => {
				if (row.agentId === FABRIC_AGENT_ID) {
					return { ...row, displayName: "Fabric" };
				}
				if (row.agentId === "fabric-ai") {
					return { ...row, displayName: "Custom name" };
				}
				if (row.agentId === "project_document_generator") {
					return {
						...row,
						framework: "LANGGRAPH",
						metadata: { icon: "folder" },
					};
				}
				return row;
			},
		),
	);
	await ensureSystemAgentCatalog();
	expect(catalog.update).toHaveBeenCalledTimes(2);
	expect(catalog.update).toHaveBeenCalledWith({
		where: {
			...systemOwner,
			agentId: FABRIC_AGENT_ID,
			displayName: "Fabric",
		},
		data: { displayName: "Stella" },
	});
	expect(catalog.update).toHaveBeenCalledWith({
		where: {
			...systemOwner,
			agentId: "project_document_generator",
			framework: "LANGGRAPH",
		},
		data: {
			framework: "LangGraph",
			deploymentUrl: expect.any(String),
			metadata: expect.objectContaining({
				icon: "folder",
				isSystemAgent: true,
				capabilities: expect.objectContaining({ requiresEditor: true }),
			}),
		},
	});
});

it("propagates a failed setup write", async () => {
	catalog.createMany.mockRejectedValueOnce(new Error("write failed"));
	await expect(ensureSystemAgentCatalog()).rejects.toThrow("write failed");
});

it("guards standalone updates by ownership and reports a failed registration", async () => {
	vi.stubEnv("VALIDATE_A2A", "false");
	vi.spyOn(console, "log").mockImplementation(() => {});
	catalog.findUnique.mockResolvedValue({ id: "example-row" });
	catalog.update.mockRejectedValueOnce(new Error("owner mismatch"));
	await expect(seedSystemAgents()).rejects.toThrow("incomplete");
	expect(catalog.update).toHaveBeenCalledWith(
		expect.objectContaining({
			where: { ...systemOwner, agentId: FABRIC_AGENT_ID },
		}),
	);
});
