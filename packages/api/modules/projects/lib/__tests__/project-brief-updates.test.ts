import { Permissions } from "@repo/permissions";
import { beforeEach, expect, it, vi } from "vitest";
import { readProjectBriefUpdates } from "../project-brief-updates";

const { resolve, visible, deleted, member, read } = vi.hoisted(() => ({
	resolve: vi.fn(),
	visible: vi.fn(),
	deleted: vi.fn(),
	member: vi.fn(),
	read: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: { member: { findFirst: member }, $queryRaw: read },
	hasProjectAccess: visible,
	isProjectSoftDeleted: deleted,
}));
vi.mock("@repo/database/src/tenant-db", () => ({
	withRLSContext: (client: unknown, fn: (tx: unknown) => unknown) =>
		fn(client),
}));
vi.mock("../../../../lib/effective-project-permissions", () => ({
	resolveEffectiveProjectPermissions: resolve,
}));

const actor = {
	projectId: "example-project",
	userId: "example-user",
	organizationId: "example-org",
};
const access = {
	organizationId: actor.organizationId,
	source: "project-member",
	isVisible: true,
	permissions: [
		Permissions.DOCUMENT_READ,
		Permissions.STORY_READ,
		Permissions.REPOSITORY_READ,
	],
};
beforeEach(() => {
	vi.resetAllMocks();
	resolve.mockResolvedValue(access);
	visible.mockResolvedValue(true);
	deleted.mockResolvedValue(false);
	member.mockResolvedValue({ id: "member" });
	read.mockResolvedValue([]);
});

it.each([
	"other-org",
	"invisible",
	"deleted",
	"not-member",
	"no-role",
	"no-access",
	"revoked-org",
])("rejects %s before looking up source records", async (kind) => {
	if (kind === "other-org") {
		resolve.mockResolvedValue({ ...access, organizationId: "other" });
	}
	if (kind === "invisible") {
		resolve.mockResolvedValue({ ...access, isVisible: false });
	}
	if (kind === "deleted") {
		deleted.mockResolvedValue(true);
	}
	if (kind === "not-member") {
		member.mockResolvedValue(null);
	}
	if (kind === "no-role") {
		resolve.mockResolvedValue({ ...access, permissions: [] });
	}
	if (kind === "no-access") {
		visible.mockResolvedValue(false);
	}
	if (kind === "revoked-org") {
		resolve.mockResolvedValue({ ...access, organizationDeleted: true });
	}
	expect(await readProjectBriefUpdates(actor)).toEqual([]);
	expect(read).not.toHaveBeenCalled();
});
it("reads only allowed kinds and drops permissions lost while loading", async () => {
	resolve
		.mockResolvedValueOnce({
			...access,
			permissions: [Permissions.STORY_READ, Permissions.DOCUMENT_READ],
		})
		.mockResolvedValueOnce({
			...access,
			permissions: [Permissions.DOCUMENT_READ],
		});
	const document = {
		title: "Guide",
		content: "Release",
		updatedAt: new Date(),
	};
	read.mockResolvedValueOnce([document]).mockResolvedValueOnce([
		{ ...document, title: "Ticket" },
	]);
	expect(await readProjectBriefUpdates(actor)).toEqual([document]);
	expect(read).toHaveBeenCalledTimes(2);
	expect(visible).toHaveBeenCalledWith(
		actor.projectId,
		actor.userId,
		actor.organizationId,
	);
});
it("scopes and bounds every source and fails closed when membership changes", async () => {
	member.mockResolvedValueOnce({ id: "member" }).mockResolvedValueOnce(null);
	read.mockResolvedValue([
		{ title: "Private", content: "Secret", updatedAt: new Date() },
	]);
	expect(await readProjectBriefUpdates(actor)).toEqual([]);
	expect(read).toHaveBeenCalledTimes(3);
	for (const [sql, ...values] of read.mock.calls) {
		expect(values).toEqual(
			expect.arrayContaining([actor.projectId, actor.organizationId]),
		);
		expect(sql.join(" ")).toContain("LIMIT 1");
	}
});

it("keeps authorized sources if an independent snapshot query fails", async () => {
	const ticket = { title: "US-18", content: "Review", updatedAt: new Date() };
	read.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce([
		ticket,
	]);
	expect(await readProjectBriefUpdates(actor)).toEqual([ticket]);
});

it("limits status checks to authorized context ids and withholds them on revocation", async () => {
	const canRead = { ...access, permissions: [Permissions.CONTEXT_READ] };
	resolve.mockResolvedValueOnce(canRead).mockResolvedValueOnce(access);
	read.mockResolvedValue([
		{ sourceId: "visible", state: "paused", kind: "repository" },
	]);
	expect(
		await readProjectBriefUpdates(actor, [
			"visible",
			"two",
			"three",
			"extra",
		]),
	).toEqual([]);
	expect(read).toHaveBeenCalledTimes(1);
	expect(read.mock.calls[0]).toContainEqual(["visible", "two", "three"]);
	read.mockClear();
	read.mockResolvedValue([]);
	await readProjectBriefUpdates(actor, ["visible"]);
	expect(read).toHaveBeenCalledTimes(3);
});
