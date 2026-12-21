import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import ProjectTimeReportPage from "../../../../app/(saas)/app/(organizations)/[organizationSlug]/projects/[id]/time-report/page";

const data = vi.hoisted(() => ({ membership: vi.fn(), project: vi.fn() }));
vi.mock("@repo/database", () => ({
	getOrganizationMembership: data.membership,
}));
vi.mock("next/navigation", () => ({
	notFound: () => {
		throw new Error("Not found");
	},
	redirect: () => {
		throw new Error("Redirect");
	},
}));
vi.mock("@saas/auth/lib/server", () => ({
	getSession: async () => ({ user: { id: "viewer" } }),
	getActiveOrganization: async () => ({ id: "org" }),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { get: data.project } },
}));
vi.mock("@saas/shared/components/TopRightControls", () => ({
	TopRightControls: () => null,
}));
vi.mock("@saas/shared/components/PageBreadcrumbs", () => ({
	PageBreadcrumbs: () => null,
}));
vi.mock("@saas/time-tracking/components/TimeReport", () => ({
	TimeReport: ({
		scope,
	}: {
		scope: { member: boolean; teamReport: boolean; peerSharing: boolean };
	}) => <output>{JSON.stringify(scope)}</output>,
}));
const visit = () =>
	ProjectTimeReportPage({
		params: Promise.resolve({ organizationSlug: "example", id: "project" }),
	});
function project(
	canViewTimeReport = false,
	org = "org",
	canRequestPeerTime = false,
) {
	data.project.mockResolvedValue({
		project: {
			organizationId: org,
			name: "Display name",
			canViewTimeReport,
			canRequestPeerTime,
		},
	});
}
beforeEach(() => {
	vi.clearAllMocks();
	data.membership.mockResolvedValue({ id: "membership" });
	project();
});
it("ordinary project members reach the same route without a team grant", async () => {
	project(false, "org", true);
	render(await visit());
	const scope = JSON.parse(screen.getByRole("status").textContent ?? "");
	expect(scope).toMatchObject({
		actorId: "viewer",
		organizationId: "org",
		projectId: "project",
		member: true,
		teamReport: false,
		peerSharing: true,
	});
});
it("guest team readers retain the existing project report without member controls", async () => {
	project(true);
	data.membership.mockResolvedValue(null);
	render(await visit());
	expect(
		JSON.parse(screen.getByRole("status").textContent ?? ""),
	).toMatchObject({ member: false, teamReport: true });
});
it("never opens a report from a different organization", async () => {
	project(true, "other");
	await expect(visit()).rejects.toThrow("Not found");
	expect(data.membership).not.toHaveBeenCalled();
});
it("a guest with no report grant cannot open the new member surface", async () => {
	data.membership.mockResolvedValue(null);
	await expect(visit()).rejects.toThrow("Not found");
});

it("does not mount controls on a deleted project", async () => {
	data.project.mockResolvedValue({
		project: {
			organizationId: "org",
			deletedAt: new Date(),
			canViewTimeReport: true,
		},
	});
	await expect(visit()).rejects.toThrow("Not found");
	expect(data.membership).not.toHaveBeenCalled();
});
