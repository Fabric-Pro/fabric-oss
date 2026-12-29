/** All new projects and drafts use one short form. Only live-project edits use the rollout switch. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
	mockGetSession,
	mockGetActiveOrganization,
	mockRedirect,
	mockIsFeatureEnabled,
	mockGetProjectSummaryById,
	WizardStub,
	SimplifiedStub,
	StartStub,
	BreadcrumbsStub,
	ControlsStub,
} = vi.hoisted(() => ({
	mockGetSession: vi.fn(),
	mockGetActiveOrganization: vi.fn(),
	mockRedirect: vi.fn(),
	mockIsFeatureEnabled: vi.fn(),
	mockGetProjectSummaryById: vi.fn(),
	WizardStub: () => null,
	SimplifiedStub: () => null,
	StartStub: () => null,
	BreadcrumbsStub: () => null,
	ControlsStub: () => null,
}));

vi.mock("@saas/auth/lib/server", () => ({
	getSession: () => mockGetSession(),
	getActiveOrganization: (slug: string) => mockGetActiveOrganization(slug),
}));

vi.mock("next/navigation", () => ({
	redirect: (target: string) => {
		mockRedirect(target);
		throw new Error(`__REDIRECT__:${target}`);
	},
}));

vi.mock("@repo/database", () => ({
	isFeatureEnabled: (...args: unknown[]) => mockIsFeatureEnabled(...args),
	getProjectSummaryById: (...args: unknown[]) =>
		mockGetProjectSummaryById(...args),
}));

vi.mock("@saas/projects/components/ProjectCreationWizard", () => ({
	ProjectCreationWizard: WizardStub,
}));

vi.mock("@saas/projects/components/SimplifiedProjectForm", () => ({
	SimplifiedProjectForm: SimplifiedStub,
}));

vi.mock("@saas/projects/components/NewProjectStart", () => ({
	NewProjectStart: StartStub,
}));

vi.mock("@saas/shared/components/PageBreadcrumbs", () => ({
	PageBreadcrumbs: BreadcrumbsStub,
}));

vi.mock("@saas/shared/components/TopRightControls", () => ({
	TopRightControls: ControlsStub,
}));

const ORG_ID = "org-A";
const ORG_SLUG = "example-org";

beforeEach(() => {
	vi.clearAllMocks();
	mockGetSession.mockResolvedValue({ user: { id: "user-1" } });
	mockGetActiveOrganization.mockResolvedValue({
		id: ORG_ID,
		name: "Example Org",
	});
	mockGetProjectSummaryById.mockResolvedValue(null);
});

afterEach(() => {
	vi.resetModules();
});

async function callPage(
	searchParams: { step?: string; projectId?: string } = {},
) {
	const mod = await import(
		"../../../app/(saas)/app/(organizations)/[organizationSlug]/projects/new/page"
	);
	return (
		mod.default as (args: {
			params: Promise<{ organizationSlug: string }>;
			searchParams: Promise<{ step?: string; projectId?: string }>;
		}) => Promise<unknown>
	)({
		params: Promise.resolve({ organizationSlug: ORG_SLUG }),
		searchParams: Promise.resolve(searchParams),
	});
}

type RenderedElement = { type: unknown; props: Record<string, unknown> };

/**
 * The first element of `type` in the returned tree: a direct child of the
 * page, or the form `NewProjectStart` wraps on a fresh visit.
 */
function childOfType(result: unknown, type: unknown): RenderedElement | null {
	const raw = (result as RenderedElement).props.children;
	const children = (Array.isArray(raw) ? raw : [raw]) as RenderedElement[];
	for (const child of children) {
		if (child?.type === type) {
			return child;
		}
		if (child?.type === StartStub) {
			const inner = childOfType(child, type);
			if (inner) {
				return inner;
			}
		}
	}
	return null;
}

describe("new-project page — SIMPLIFIED_PROJECT_CREATION", () => {
	it.each([false, true])(
		"offers the short form and repository import on a fresh visit (editing flag %s)",
		async (flag) => {
			mockIsFeatureEnabled.mockResolvedValue(flag);
			const result = await callPage();
			const start = childOfType(result, StartStub);
			expect(start?.props).toMatchObject({
				organizationId: ORG_ID,
				projectsBasePath: `/app/${ORG_SLUG}/projects`,
			});
			expect(childOfType(start, SimplifiedStub)?.props).toMatchObject({
				organizationId: ORG_ID,
				hideHeading: true,
			});
			expect(childOfType(result, WizardStub)).toBeNull();
			expect(mockIsFeatureEnabled).not.toHaveBeenCalled();
		},
	);
	it("resumes an old draft without the wizard even when the editing flag is off", async () => {
		mockIsFeatureEnabled.mockResolvedValue(false);
		mockGetProjectSummaryById.mockResolvedValue({
			id: "proj-1",
			name: "Draft",
			status: "DRAFT",
		});
		const result = await callPage({ step: "3", projectId: "proj-1" });
		expect(childOfType(result, StartStub)).toBeNull();
		expect(childOfType(result, WizardStub)).toBeNull();
		expect(childOfType(result, SimplifiedStub)?.props).toMatchObject({
			projectId: "proj-1",
		});
	});
	it("does not offer the import when continuing a project", async () => {
		mockIsFeatureEnabled.mockResolvedValue(true);
		mockGetProjectSummaryById.mockResolvedValue({
			id: "proj-1",
			name: "Draft",
			status: "DRAFT",
		});

		const result = await callPage({ projectId: "proj-1" });

		expect(childOfType(result, StartStub)).toBeNull();
		expect(childOfType(result, SimplifiedStub)).not.toBeNull();
	});
});

describe("new-project page — an ACTIVE project on the creation route", () => {
	const activeProject = {
		id: "proj-live",
		name: "Live project",
		status: "ACTIVE",
	};
	const draftProject = {
		id: "proj-draft",
		name: "Half-finished",
		status: "DRAFT",
	};

	// The "Edit Project" link on an ACTIVE project sends the user here with
	// `?step=1&projectId=`, which is the requirements/code mismatch the card
	// names: an already-live project has nothing to do on a creation form, so
	// it lands on the edit screen instead.
	it("sends an ACTIVE project to the edit screen", async () => {
		mockIsFeatureEnabled.mockResolvedValue(true);
		mockGetProjectSummaryById.mockResolvedValue(activeProject);

		await expect(
			callPage({ step: "1", projectId: "proj-live" }),
		).rejects.toThrow(
			"__REDIRECT__:/app/example-org/projects/proj-live/edit",
		);
		expect(mockRedirect).toHaveBeenCalledWith(
			"/app/example-org/projects/proj-live/edit",
		);
	});

	// The redirect is part of what the flag turns on. With the flag off the
	// route must still behave exactly as it did before, or rolling back would
	// change a second thing as a side effect.
	it("leaves the route alone for an ACTIVE project when the flag is off", async () => {
		mockIsFeatureEnabled.mockResolvedValue(false);
		mockGetProjectSummaryById.mockResolvedValue(activeProject);

		const result = await callPage({ step: "1", projectId: "proj-live" });

		expect(mockRedirect).not.toHaveBeenCalled();
		expect(childOfType(result, WizardStub)).not.toBeNull();
	});

	it("lets an unfinished DRAFT through to the simplified form", async () => {
		mockIsFeatureEnabled.mockResolvedValue(true);
		mockGetProjectSummaryById.mockResolvedValue(draftProject);

		const result = await callPage({ projectId: "proj-draft" });

		expect(mockRedirect).not.toHaveBeenCalled();
		expect(childOfType(result, SimplifiedStub)?.props).toMatchObject({
			projectId: "proj-draft",
		});
	});

	// A project id that does not resolve — deleted, or belonging to someone
	// else — must not redirect anywhere that would confirm it exists.
	it("does not redirect for a project the user cannot see", async () => {
		mockIsFeatureEnabled.mockResolvedValue(true);
		mockGetProjectSummaryById.mockResolvedValue(null);

		const result = await callPage({ projectId: "proj-someone-elses" });

		expect(mockRedirect).not.toHaveBeenCalled();
		expect(childOfType(result, SimplifiedStub)).not.toBeNull();
	});
});

describe("new-project page — where the flag is read", () => {
	// Resolved per request against the organization, never from a build-time
	// NEXT_PUBLIC_ mirror: that is what makes the switch a console change
	// rather than a redeploy.
	it("asks the runtime resolver, scoped to the organization", async () => {
		mockIsFeatureEnabled.mockResolvedValue(true);

		mockGetProjectSummaryById.mockResolvedValue({
			id: "proj-1",
			name: "Live",
			status: "ACTIVE",
		});
		await expect(callPage({ projectId: "proj-1" })).rejects.toThrow(
			/__REDIRECT__/,
		);

		expect(mockIsFeatureEnabled).toHaveBeenCalledWith(
			"SIMPLIFIED_PROJECT_CREATION",
			ORG_ID,
		);
	});
});
