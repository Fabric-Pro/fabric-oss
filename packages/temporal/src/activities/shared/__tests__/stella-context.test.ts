import { beforeEach, expect, it, vi } from "vitest";
import { canUseProjectSources, checkProjectSources } from "../stella-context";

const h = vi.hoisted(() => ({
	access: vi.fn(),
	member: vi.fn(),
	checks: vi.fn(),
	privateIds: vi.fn(),
	live: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: {
		member: { findFirst: h.member },
		projectContextUrlPage: {
			findMany: async () => [
				{ id: "page", parentContextId: "parent", content: "saved" },
			],
		},
		projectContextConversationBundle: { findMany: async () => [] },
	},
	hasProjectAccess: async () => true,
	isProjectSoftDeleted: async () => false,
	Permissions: { CONTEXT_READ: "read" },
	hasPermission: (p: string[], key: string) => p.includes(key),
	findConfidentialTranscriptContextIds: h.privateIds,
}));
vi.mock("@repo/rag/lib/context-quality/project-access", () => ({
	resolveEffectiveProjectPermissions: h.access,
}));
vi.mock("@repo/database/src/tenant-db", () => ({
	withRLSContext: (
		_db: unknown,
		fn: (tx: { $queryRaw: typeof h.checks }) => unknown,
	) => fn({ $queryRaw: h.checks }),
}));
vi.mock("../stella-verification", () => ({ verifySource: h.live }));
const actor = { projectId: "p", userId: "u", organizationId: "org" };
const permission = {
	organizationId: "org",
	source: "member",
	permissions: ["read"],
};
const now = new Date();
const hit = (id: string) => ({
	id,
	type: "TEXT",
	content: "saved",
	score: 1,
	chatSource: { id, updatedAt: now.toISOString() },
});
const check = (sourceId: string) => ({
	sourceId,
	sourceUpdatedAt: now,
	kind: "folder",
	state: "overdue",
	observedAt: now,
});
beforeEach(() => {
	vi.resetAllMocks();
	h.member.mockResolvedValue({ id: "member" });
	h.access.mockResolvedValue(permission);
	h.privateIds.mockResolvedValue(new Set());
	h.live.mockResolvedValue("File changed.");
});
it.each([
	{ permissions: [] },
	{ organizationId: "other" },
	{ isVisible: false },
	{ organizationDeleted: true },
	{ source: "none" },
])("denies a restricted source %j", async (patch) => {
	h.access.mockResolvedValue({ ...permission, ...patch });
	expect(await canUseProjectSources(actor)).toBe(false);
});
it("discards confidential, unbound, withdrawn and superseded excerpts", async () => {
	h.privateIds.mockResolvedValue(new Set(["private"]));
	h.checks.mockResolvedValue([
		check("private"),
		{ ...check("old"), sourceUpdatedAt: new Date(0) },
		{ ...check("good"), kind: null },
	]);
	const { results, notes } = await checkProjectSources(actor, [
		hit("private"),
		hit("old"),
		{ ...hit("missing"), type: "PROJECT_SUMMARY" },
		{ ...hit("bad"), chatSource: undefined, metadata: { id: "good" } },
		hit("good"),
	]);
	expect(results).toEqual([hit("good")]);
	expect(notes.get("good")).toContain("Saved in Fabric");
	expect(h.live).not.toHaveBeenCalled();
});
it("checks only the first two distinct stale matches, and removes a withdrawn file after the check", async () => {
	h.checks
		.mockResolvedValueOnce(["c", "b", "a"].map(check))
		.mockResolvedValueOnce(["b", "c"].map(check));
	const { results, notes } = await checkProjectSources(
		actor,
		["a", "a", "b", "c"].map(hit),
	);
	expect(h.live.mock.calls.map((args) => args[1])).toEqual(["a", "b"]);
	expect(results).toEqual(["b", "c"].map(hit));
	expect(notes.get("b")).toContain("File changed.");
	expect(notes.get("c")).not.toContain("File changed.");
});
it("drops all passages if membership was revoked while checking", async () => {
	h.checks.mockResolvedValue([check("a")]);
	h.live.mockImplementation(async () => {
		h.member.mockResolvedValue(null);
		return "changed";
	});
	expect(await checkProjectSources(actor, [hit("a")])).toEqual({
		results: [],
		notes: new Map(),
		denied: true,
	});
});
it("confirms the body and parent of each page or bundle after retrieval", async () => {
	h.checks.mockResolvedValue([{ ...check("parent"), kind: "link" }]);
	const page = {
		...hit("page"),
		chatSource: { id: "parent", child: "page" as const },
	};
	const bundle = {
		...hit("bundle"),
		chatSource: { id: "parent", child: "bundle" as const },
	};
	const { results } = await checkProjectSources(actor, [
		page,
		bundle,
		{ ...page, content: "old" },
	]);
	expect(results).toEqual([page]);
});
