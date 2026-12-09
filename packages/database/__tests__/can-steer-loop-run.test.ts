/**
 * `canSteerLoopRun`: the one rule the API (start, plan decisions) and the
 * Loop activities ask before a Fabric Loop run is started or steered.
 */
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	projectFindUnique: vi.fn(),
	memberFindFirst: vi.fn(),
	projectMemberFindUnique: vi.fn(),
}));

vi.mock("../prisma/client", () => ({
	db: {
		project: { findUnique: mocks.projectFindUnique },
		member: { findFirst: mocks.memberFindFirst },
		projectMember: { findUnique: mocks.projectMemberFindUnique },
	},
	Prisma: { JsonNull: Symbol("JsonNull") },
	ProjectMemberRole: {
		OWNER: "OWNER",
		PROJECT_ADMIN: "PROJECT_ADMIN",
		EDITOR: "EDITOR",
		COMMENTER: "COMMENTER",
		VIEWER: "VIEWER",
	},
}));

import { canSteerLoopRun } from "../prisma/queries/projects/projects";

const PROJECT = "example-project";
const ORG = "example-org";
const USER = "example-user";

function project(over: Record<string, unknown> = {}) {
	mocks.projectFindUnique.mockResolvedValue({
		userId: "example-creator",
		organizationId: ORG,
		readOnlyMode: false,
		organization: { deletedAt: null },
		...over,
	});
}
const guest = (role: string, over: Record<string, unknown> = {}) =>
	mocks.projectMemberFindUnique.mockResolvedValue({
		role,
		acceptedAt: new Date("2026-01-01"),
		expiresAt: null,
		...over,
	});

beforeEach(() => {
	mocks.projectFindUnique.mockReset();
	mocks.memberFindFirst.mockReset().mockResolvedValue(null);
	mocks.projectMemberFindUnique.mockReset().mockResolvedValue(null);
	project();
});

it("lets an invited guest editor steer, with no organization membership", async () => {
	guest("EDITOR");
	await expect(canSteerLoopRun(PROJECT, USER, ORG)).resolves.toEqual({
		ok: true,
	});
});

it("lets the organization member who created the project steer", async () => {
	project({ userId: USER });
	mocks.memberFindFirst.mockResolvedValue({ role: "member" });
	await expect(canSteerLoopRun(PROJECT, USER, ORG)).resolves.toEqual({
		ok: true,
	});
});

it.each([
	["a guest viewer", () => guest("VIEWER")],
	["a guest commenter", () => guest("COMMENTER")],
	[
		"an invitation not yet accepted",
		() => guest("EDITOR", { acceptedAt: null }),
	],
	[
		"an expired guest",
		() => guest("EDITOR", { expiresAt: new Date("2026-01-02") }),
	],
	["a removed member (no rows left)", () => {}],
	[
		"an organization member who can't open the project",
		() => mocks.memberFindFirst.mockResolvedValue({ role: "member" }),
	],
])("refuses %s", async (_name, arrange) => {
	arrange();
	await expect(canSteerLoopRun(PROJECT, USER, ORG)).resolves.toEqual({
		ok: false,
		reason: "access",
	});
});

it.each([
	["a deleted organization", { organization: { deletedAt: new Date() } }],
	["another organization's project", { organizationId: "other-org" }],
	["a personal project", { organizationId: null }],
])("refuses %s even for an editor", async (_name, over) => {
	guest("EDITOR");
	project(over);
	await expect(canSteerLoopRun(PROJECT, USER, ORG)).resolves.toEqual({
		ok: false,
		reason: "access",
	});
});

it("refuses a missing project and an empty organization", async () => {
	guest("EDITOR");
	await expect(canSteerLoopRun(PROJECT, USER, "")).resolves.toEqual({
		ok: false,
		reason: "access",
	});
	mocks.projectFindUnique.mockResolvedValue(null);
	await expect(canSteerLoopRun(PROJECT, USER, ORG)).resolves.toEqual({
		ok: false,
		reason: "access",
	});
});

it("says read-only for a read-only project, but only to someone who could otherwise steer", async () => {
	project({ readOnlyMode: true });
	guest("EDITOR");
	await expect(canSteerLoopRun(PROJECT, USER, ORG)).resolves.toEqual({
		ok: false,
		reason: "read-only",
	});
	guest("VIEWER");
	await expect(canSteerLoopRun(PROJECT, USER, ORG)).resolves.toEqual({
		ok: false,
		reason: "access",
	});
});
