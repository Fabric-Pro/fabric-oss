import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	findFirst: vi.fn(),
	findMany: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: {
		agentTemplateInstance: {
			findFirst: h.findFirst,
			findMany: h.findMany,
		},
	},
}));

import type { ExternalApiContext } from "../../types";
import { getExposedAgent } from "../get-agent";
import { listExposedAgents } from "../list-agents";

const organizationKey: ExternalApiContext = {
	userId: "example-user",
	organizationId: "example-org",
	keyType: "organization",
	keyId: "example-key",
	keyPrefix: "example",
	scopes: ["agents:read"],
};
const personalKey: ExternalApiContext = {
	...organizationKey,
	organizationId: undefined,
	keyType: "personal",
};
const keys = [
	{
		name: "an organization key",
		ctx: organizationKey,
		filter: { organizationId: "example-org" },
	},
	{
		name: "an OAuth token",
		ctx: { ...organizationKey, keyType: "oauth" as const },
		filter: { organizationId: "example-org" },
	},
	{
		name: "a personal key",
		ctx: personalKey,
		filter: { userId: "example-user", organizationId: null },
	},
];
const exposed = { isApiExposed: true, status: "ACTIVE" };
const row = {
	id: "example-instance-id",
	sId: "example-instance",
	name: "Example agent",
	description: "Answers example questions",
	executionMode: "SINGLE",
	goal: null,
	maxIterations: 5,
	apiConfig: { exampleInput: { query: "Example" } },
	version: 2,
	template: {
		slug: "example-template",
		displayName: "Example template",
		category: "GENERAL",
		description: "Example template",
	},
	deployment: null,
};

beforeEach(() => {
	vi.clearAllMocks();
});

describe("getExposedAgent", () => {
	it.each(keys)("scopes the stable identifier to $name", async (key) => {
		h.findFirst.mockResolvedValueOnce(row);

		const agent = await getExposedAgent("example-instance", key.ctx);

		expect(h.findFirst).toHaveBeenCalledOnce();
		expect(h.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { sId: "example-instance", ...key.filter, ...exposed },
			}),
		);
		expect(agent).toMatchObject({
			id: "example-instance-id",
			sId: "example-instance",
			exampleInput: { query: "Example" },
			deployment: null,
		});
	});

	it.each(keys)("scopes the record id fallback to $name", async (key) => {
		h.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(row);

		const agent = await getExposedAgent("example-instance-id", key.ctx);

		expect(h.findFirst).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				where: { id: "example-instance-id", ...key.filter, ...exposed },
			}),
		);
		expect(agent?.id).toBe("example-instance-id");
	});

	it.each(keys)("hides an unknown agent from $name", async (key) => {
		h.findFirst.mockResolvedValue(null);

		expect(await getExposedAgent("example-foreign", key.ctx)).toBeNull();
		expect(h.findFirst).toHaveBeenCalledTimes(2);
		for (const [query] of h.findFirst.mock.calls) {
			expect(query.where).toMatchObject({ ...key.filter, ...exposed });
		}
	});

	it("never widens an organization key to personal agents", async () => {
		h.findFirst.mockResolvedValue(null);

		await getExposedAgent("example-instance", organizationKey);

		for (const [query] of h.findFirst.mock.calls) {
			expect(query.where.organizationId).toBe("example-org");
			expect(query.where).not.toHaveProperty("OR");
		}
	});
});

describe("listExposedAgents", () => {
	it.each(keys)("lists only agents of $name's tenant", async (key) => {
		h.findMany.mockResolvedValue([row]);

		const agents = await listExposedAgents(key.ctx);

		expect(h.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { ...key.filter, ...exposed },
				orderBy: { name: "asc" },
			}),
		);
		expect(agents).toEqual([
			expect.objectContaining({
				id: "example-instance-id",
				sId: "example-instance",
				deploymentId: undefined,
			}),
		]);
	});

	it("returns an empty list when the tenant exposes no agent", async () => {
		h.findMany.mockResolvedValue([]);

		expect(await listExposedAgents(personalKey)).toEqual([]);
	});
});
