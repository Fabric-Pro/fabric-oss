import { Permissions } from "@repo/permissions";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	visible: vi.fn(),
	project: vi.fn(),
	list: vi.fn(),
	dismiss: vi.fn(),
	audit: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: { project: { findFirst: mocks.project } },
	hasProjectAccess: mocks.visible,
	listStoryImplementationCandidates: mocks.list,
	dismissStoryImplementationCandidate: mocks.dismiss,
}));
vi.mock("../../../../lib/effective-project-permissions", () => ({
	resolveEffectiveProjectPermissions: mocks.access,
}));
vi.mock("../../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.audit,
}));

import {
	dismissImplementationCandidate,
	listImplementationCandidates,
} from "../implementation-candidates";

const project = { projectId: "project", organizationId: "org" };
const evidence = {
	...project,
	candidateId: "candidate",
	mergeCommitSha: "a".repeat(40),
	mergedAt: new Date("2026-11-20T12:00:00.123Z"),
};
const audit = {
	request: {},
	actor: { type: "api_key" as const, userId: "user" },
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.access.mockResolvedValue({
		source: "project-member",
		organizationId: "org",
		isVisible: true,
		organizationDeleted: false,
		permissions: [Permissions.STORY_READ, Permissions.STORY_UPDATE],
	});
	mocks.visible.mockResolvedValue(true);
	mocks.project.mockResolvedValue({ id: "project" });
	mocks.list.mockResolvedValue([
		{
			id: evidence.candidateId,
			mergeCommitSha: evidence.mergeCommitSha,
			mergedAt: evidence.mergedAt,
			storyId: "story",
			story: { title: "Example" },
		},
	]);
	mocks.dismiss.mockResolvedValue({ dismissed: true });
});

describe("authorized implementation candidate operations", () => {
	it("admits a visible project guest and scopes the final query to the host", async () => {
		expect(
			(await listImplementationCandidates(project, "user")).candidates,
		).toHaveLength(1);
		expect(mocks.list).toHaveBeenCalledWith("project", "org");
	});

	it.each([
		{ organizationId: null },
		{ organizationId: "other-org" },
		{ source: "none" },
		{ organizationDeleted: true },
		{ isVisible: false },
	])("refuses an unavailable project boundary %o", async (change) => {
		mocks.access.mockResolvedValue({
			source: "project-member",
			organizationId: "org",
			permissions: [Permissions.STORY_READ],
			...change,
		});
		await expect(
			listImplementationCandidates(project, "user"),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.list).not.toHaveBeenCalled();
	});

	it("checks current write permission independently of caller credential scope", async () => {
		mocks.access.mockResolvedValue({
			source: "project-member",
			organizationId: "org",
			permissions: [Permissions.STORY_READ],
		});
		await expect(
			dismissImplementationCandidate(evidence, "user", audit),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.dismiss).not.toHaveBeenCalled();
		expect(mocks.audit).not.toHaveBeenCalled();
	});

	it("audits exactly one successful conditional dismissal with its API actor", async () => {
		expect(
			await dismissImplementationCandidate(evidence, "user", audit),
		).toEqual({ dismissed: true });
		expect(mocks.dismiss).toHaveBeenCalledWith(evidence);
		expect(mocks.audit).toHaveBeenCalledWith(
			{},
			expect.objectContaining({
				actor: audit.actor,
				organizationId: "org",
				projectId: "project",
				resource: { type: "story", id: "story", name: "Example" },
			}),
		);
		mocks.dismiss.mockResolvedValue({ dismissed: false });
		expect(
			await dismissImplementationCandidate(evidence, "user", audit),
		).toEqual({ dismissed: false });
		expect(mocks.audit).toHaveBeenCalledOnce();
	});

	it("does not dismiss newer evidence using the earlier timestamp", async () => {
		mocks.list.mockResolvedValue([
			{
				id: evidence.candidateId,
				mergeCommitSha: evidence.mergeCommitSha,
				mergedAt: new Date("2026-11-21T12:00:00.123Z"),
			},
		]);
		expect(
			await dismissImplementationCandidate(evidence, "user", audit),
		).toEqual({ dismissed: false });
		expect(mocks.dismiss).not.toHaveBeenCalled();
		expect(mocks.audit).not.toHaveBeenCalled();
	});
});
