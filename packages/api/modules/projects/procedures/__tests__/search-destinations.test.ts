import { call } from "@orpc/server";
import { Permissions } from "@repo/permissions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	projects: vi.fn(),
	featureEnabled: vi.fn(),
	resolveOrganization: vi.fn(),
}));

vi.mock("@repo/database/prisma/queries/projects/searchable-projects", () => ({
	listSearchableProjects: mocks.projects,
}));
vi.mock("@repo/database", () => ({
	db: {},
	isFeatureEnabled: mocks.featureEnabled,
}));
vi.mock("../../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	const { Permissions: permissions } = await import("@repo/permissions");
	return {
		Permissions: permissions,
		tenantProtectedProcedure: os
			.$context<{ headers: Headers }>()
			.use(({ next }) =>
				next({
					context: { user: { id: "user_example" }, session: {} },
				}),
			),
		resolveOrganizationIdForCaller: mocks.resolveOrganization,
		requireProjectPermission: () => os.middleware(({ next }) => next()),
		enforceAiRateLimit: vi.fn(),
	};
});
vi.mock("../../../../orpc/middleware/project-visibility", async () => {
	const { os } = await import("@orpc/server");
	return {
		projectNotFoundUnlessVisible: os.middleware(({ next }) => next()),
	};
});

import { listSearchDestinationsProcedure } from "../search-destinations";

const context = { headers: new Headers() };
const READER = [Permissions.PROJECT_READ];
const MEMBER = [
	Permissions.PROJECT_READ,
	Permissions.STORY_READ,
	Permissions.PROJECT_SETTINGS_READ,
];

function list(organizationId: string | null = "org_example") {
	return call(
		listSearchDestinationsProcedure,
		{ organizationId },
		{ context },
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubEnv("NEXT_PUBLIC_FABRIC_FEATURE_TEST_CASES", "false");
	mocks.resolveOrganization.mockResolvedValue("org_example");
	mocks.featureEnabled.mockResolvedValue(false);
	mocks.projects.mockResolvedValue([]);
});

afterEach(() => vi.unstubAllEnvs());

describe("project search destinations", () => {
	it("lists nothing without an organization the caller belongs to", async () => {
		expect(await list(null)).toEqual({ projects: [] });
		mocks.resolveOrganization.mockResolvedValue(null);
		expect(await list("org_other")).toEqual({ projects: [] });
		expect(mocks.projects).not.toHaveBeenCalled();
	});

	it("asks only for the resolved organization's projects of this caller", async () => {
		await list();
		expect(mocks.projects).toHaveBeenCalledWith({
			organizationId: "org_example",
			userId: "user_example",
		});
	});

	it("offers settings and the roadmap only where the grant reaches them", async () => {
		mocks.projects.mockResolvedValue([
			{
				id: "project_member",
				name: "Member project",
				projectTabConfig: null,
				projectTabPrefs: null,
				permissions: MEMBER,
			},
			{
				id: "project_reader",
				name: "Reader project",
				projectTabConfig: null,
				projectTabPrefs: null,
				permissions: READER,
			},
		]);
		const { projects } = await list();
		const [member, reader] = projects;

		expect(member.tabs).toEqual(
			expect.arrayContaining(["overview", "stories", "settings"]),
		);
		expect(member.tabs).not.toContain("outcomes");
		expect(member.settingsSections.map(({ id }) => id)).toEqual(
			expect.arrayContaining(["general", "project-management"]),
		);
		expect(member.settingsSections.map(({ id }) => id)).not.toEqual(
			expect.arrayContaining([
				"members",
				"danger",
				"publishing",
				"testing",
			]),
		);
		expect(
			member.settingsSections.find(
				({ id }) => id === "project-management",
			)?.keywords,
		).toContain("categories");

		expect(reader.tabs).toContain("overview");
		expect(reader.tabs).not.toContain("stories");
		expect(reader.tabs).not.toContain("settings");
		expect(reader.settingsSections).toEqual([]);
	});

	it("names the Overview refresh mode under AI assistant only while the refresh is on (Fizzy #2188)", async () => {
		mocks.projects.mockResolvedValue([
			{
				id: "project_member",
				name: "Member project",
				projectTabConfig: null,
				projectTabPrefs: null,
				permissions: MEMBER,
			},
		]);
		const aiAssistant = async () =>
			(await list()).projects[0]?.settingsSections.find(
				({ id }) => id === "ai-assistant",
			);

		const off = await aiAssistant();
		expect(off?.keywords).not.toContain("Overview refresh mode");
		expect(off?.description).not.toContain("Overview refresh mode");

		mocks.featureEnabled.mockImplementation(
			async (flag: string) => flag === "PROJECT_OVERVIEW_REFRESH",
		);
		const on = await aiAssistant();
		expect(on?.keywords).toContain("Overview refresh mode");
		expect(on?.keywords).toContain("Recommend To Be");
		expect(on?.description).toContain("Overview refresh mode");
		expect(mocks.featureEnabled).toHaveBeenCalledWith(
			"PROJECT_OVERVIEW_REFRESH",
			"org_example",
		);
	});

	it("leaves out a page the project or the viewer hid", async () => {
		mocks.projects.mockResolvedValue([
			{
				id: "project_example",
				name: "Example project",
				projectTabConfig: { overrides: { decisions: false } },
				projectTabPrefs: { hidden: ["documents", "settings"] },
				permissions: MEMBER,
			},
		]);
		const [project] = (await list()).projects;

		expect(project.tabs).not.toContain("decisions");
		expect(project.tabs).not.toContain("documents");
		// Settings is a protected tab: no preference hides it.
		expect(project.tabs).toContain("settings");
	});
});
