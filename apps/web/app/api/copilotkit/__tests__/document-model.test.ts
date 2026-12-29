import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	local: vi.fn(),
	read: vi.fn(),
}));
vi.mock("@repo/api/modules/ai-config/lib/available-models", () => ({
	listAvailableModels: mocks.list,
}));
vi.mock("@repo/api/orpc/middleware/require-permission", () => ({
	assertSessionOrganizationPermission: mocks.read,
}));
vi.mock("@repo/ai/lib/ollama-servers", () => ({
	resolveOllamaPick: mocks.local,
}));

import { allowsDocumentModel } from "../document-model";

const input = {
	userId: "viewer",
	organizationId: "org",
	activeOrganizationId: "org",
	agentId: "project_document_generator",
	documentId: "doc",
	pick: "available",
};
const catalog = {
	defaultProvider: "CUSTOM",
	configuredProviders: [],
	models: [{ canonicalName: "available" }],
};
beforeEach(() => {
	vi.resetAllMocks();
	mocks.list.mockResolvedValue(catalog);
});
it("permits only the active member's tool catalog", async () => {
	expect(await allowsDocumentModel(input)).toBe(true);
	expect(mocks.list).toHaveBeenCalledWith(
		expect.objectContaining({
			organizationId: "org",
			userId: "viewer",
			taskType: "TOOL_CALLING",
		}),
	);
	expect(await allowsDocumentModel({ ...input, pick: "unknown" })).toBe(
		false,
	);
	mocks.read.mockRejectedValue(new Error("revoked"));
	expect(await allowsDocumentModel(input)).toBe(false);
});
it.each([
	{ activeOrganizationId: "elsewhere" },
	{ impersonatedBy: "admin" },
	{ documentId: null },
	{ agentId: "other" },
])("declines invalid scope %o", async (extra) => {
	expect(await allowsDocumentModel({ ...input, ...extra })).toBe(false);
	expect(mocks.list).not.toHaveBeenCalled();
});
it("keeps fixed deployments and plan catalog picks separate", async () => {
	mocks.list.mockResolvedValue({
		...catalog,
		configuredProviders: [{ provider: "CUSTOM", hasFixedModel: true }],
	});
	expect(await allowsDocumentModel(input)).toBe(false);
	const pick = `ollama:${"a".repeat(64)}`;
	expect(await allowsDocumentModel({ ...input, pick })).toBe(true);
	expect(mocks.local).toHaveBeenCalledWith(pick, "viewer", "org");
	mocks.list.mockResolvedValue({
		...catalog,
		chatgptPlan: { models: catalog.models },
	});
	expect(await allowsDocumentModel({ ...input, pick })).toBe(false);
	expect(
		await allowsDocumentModel({ ...input, pick: "chatgpt-plan:available" }),
	).toBe(true);
});

it("refuses organization picks on a personal fallback key", async () => {
	mocks.list.mockResolvedValue({ ...catalog, usingPersonalFallback: true });
	expect(await allowsDocumentModel(input)).toBe(false);
});
