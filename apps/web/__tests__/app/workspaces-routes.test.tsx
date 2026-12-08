/** Document Workspaces and generated Pages have separate routes and compatible saved links. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	getOrganizationBySlug: vi.fn(),
	getAccessibleFrameById: vi.fn(),
	getPrototypeOriginForViewer: vi.fn(),
	getWorkspaceAccessContext: vi.fn(),
	redirectIntoOrganization: vi.fn(),
}));
class RedirectSignal extends Error {
	constructor(readonly location: string) {
		super(`REDIRECT:${location}`);
	}
}
vi.mock("next/navigation", () => ({
	redirect: (location: string) => {
		throw new RedirectSignal(location);
	},
	notFound: () => {
		throw new Error("NOT_FOUND");
	},
}));
vi.mock("@saas/auth/lib/server", () => ({ getSession: mocks.getSession }));
vi.mock("@repo/database", () => ({
	getOrganizationBySlug: mocks.getOrganizationBySlug,
	getAccessibleFrameById: mocks.getAccessibleFrameById,
	getPrototypeOriginForViewer: mocks.getPrototypeOriginForViewer,
	getWorkspaceAccessContext: mocks.getWorkspaceAccessContext,
}));
vi.mock("@saas/organizations/lib/account-route-redirect", () => ({
	redirectIntoOrganization: mocks.redirectIntoOrganization,
}));
function PageBreadcrumbsStub(_: { items: { label: string; href?: string }[] }) {
	return null;
}
vi.mock("@saas/shared/components/PageBreadcrumbs", () => ({
	PageBreadcrumbs: PageBreadcrumbsStub,
}));
vi.mock("@saas/shared/components/TopRightControls", () => ({
	TopRightControls: () => null,
}));
vi.mock("@saas/pages/components/PageView", () => ({ PageView: () => null }));
vi.mock("@saas/pages/components/PagesList", () => ({ PagesList: () => null }));
vi.mock("@saas/workspaces/components/WorkspacesList", () => ({
	WorkspacesList: () => null,
}));
vi.mock("@saas/workspaces/components/WorkspaceDetail", () => ({
	WorkspaceDetail: () => null,
}));
const ORG = "../../app/(saas)/app/(organizations)/[organizationSlug]";
const workspaceRoute = () => import(`${ORG}/workspaces/[id]/page`);
const pageRoute = () => import(`${ORG}/pages/[frameId]/page`);
const openWorkspace = async (id: string) =>
	(await workspaceRoute()).default({
		params: Promise.resolve({ organizationSlug: "example-org", id }),
	});
const openPage = async (frameId: string, from?: string) =>
	(await pageRoute()).default({
		params: Promise.resolve({ organizationSlug: "example-org", frameId }),
		searchParams: Promise.resolve(from ? { from } : {}),
	});
type Element = {
	type?: unknown;
	props?: { children?: unknown; items?: unknown };
};
function breadcrumbsOf(node: unknown): { label: string; href?: string }[] {
	const queue: unknown[] = [node];
	while (queue.length) {
		const current = queue.shift() as Element | Element[] | null;
		if (Array.isArray(current)) {
			queue.push(...current);
		} else if (current && typeof current === "object") {
			if (current.type === PageBreadcrumbsStub) {
				return current.props?.items as {
					label: string;
					href?: string;
				}[];
			}
			queue.push(current.props?.children);
		}
	}
	throw new Error("No breadcrumbs rendered");
}
async function redirectTarget(run: () => Promise<unknown>) {
	try {
		await run();
	} catch (error) {
		if (error instanceof RedirectSignal) return error.location;
		throw error;
	}
	throw new Error("Expected redirect");
}
beforeEach(() => {
	vi.clearAllMocks();
	mocks.getSession.mockResolvedValue({
		user: { id: "user-1", email: "dev@example.com" },
	});
	mocks.getOrganizationBySlug.mockResolvedValue({
		id: "org-1",
		slug: "example-org",
	});
	mocks.getWorkspaceAccessContext.mockResolvedValue(null);
	mocks.getAccessibleFrameById.mockResolvedValue(null);
	mocks.getPrototypeOriginForViewer.mockResolvedValue(null);
});
describe("document Workspaces", () => {
	it("opens an accessible document workspace at its original URL", async () => {
		mocks.getWorkspaceAccessContext.mockResolvedValue({
			organizationId: "org-1",
		});
		expect(await openWorkspace("docs-1")).toBeTruthy();
		expect(mocks.getAccessibleFrameById).not.toHaveBeenCalled();
	});
	it("redirects an authorized generated page's former URL to Pages", async () => {
		mocks.getAccessibleFrameById.mockResolvedValue({
			id: "page-1",
			surface: "workspace",
		});
		expect(await redirectTarget(() => openWorkspace("page-1"))).toBe(
			"/app/example-org/pages/page-1",
		);
		expect(mocks.getAccessibleFrameById).toHaveBeenCalledWith(
			expect.objectContaining({
				organizationId: "org-1",
				userId: "user-1",
				id: "page-1",
			}),
		);
	});
	it("does not expose another organization's workspace or a denied page", async () => {
		mocks.getWorkspaceAccessContext.mockResolvedValue({
			organizationId: "org-2",
		});
		await expect(openWorkspace("foreign-1")).rejects.toThrow("NOT_FOUND");
	});
	it("keeps non-page frame links in the frame viewer", async () => {
		mocks.getAccessibleFrameById.mockResolvedValue({
			id: "frame-1",
			surface: "artifact",
		});
		expect(await redirectTarget(() => openWorkspace("frame-1"))).toBe(
			"/app/example-org/frames/frame-1",
		);
	});
});
describe("generated Pages", () => {
	it("opens an accessible generated page without loading document workspace data", async () => {
		mocks.getAccessibleFrameById.mockResolvedValue({
			id: "page-1",
			title: "Status",
			surface: "workspace",
		});
		expect(await openPage("page-1")).toBeTruthy();
		expect(mocks.getWorkspaceAccessContext).not.toHaveBeenCalled();
	});
	describe("a prototype's trail back to its feature", () => {
		const prototype = {
			id: "page-1",
			title: "Prototype: Sign in",
			surface: "workspace",
			sourceRunType: "prototype",
		};
		const origin = {
			project: { id: "proj-1", name: "Example Project" },
			story: { id: "story-1", title: "Sign in" },
		};

		it("leads back to the feature when opened from it", async () => {
			mocks.getAccessibleFrameById.mockResolvedValue(prototype);
			mocks.getPrototypeOriginForViewer.mockResolvedValue(origin);

			const trail = breadcrumbsOf(await openPage("page-1", "feature"));

			expect(mocks.getPrototypeOriginForViewer).toHaveBeenCalledWith({
				frameId: "page-1",
				organizationId: "org-1",
				userId: "user-1",
			});
			expect(trail).toEqual([
				{ label: "Projects", href: "/app/example-org/projects" },
				{
					label: "Example Project",
					href: "/app/example-org/projects/proj-1",
				},
				{
					label: "Sign in",
					href: "/app/example-org/projects/proj-1/stories/story-1",
				},
				{ label: "Prototype: Sign in" },
			]);
		});

		it("keeps the Pages trail for a shared link, without looking the feature up", async () => {
			mocks.getAccessibleFrameById.mockResolvedValue(prototype);

			const trail = breadcrumbsOf(await openPage("page-1"));

			expect(mocks.getPrototypeOriginForViewer).not.toHaveBeenCalled();
			expect(trail[0]).toEqual({
				label: "Pages",
				href: "/app/example-org/pages",
			});
		});

		it("keeps the Pages trail when the viewer cannot open the feature's project", async () => {
			mocks.getAccessibleFrameById.mockResolvedValue(prototype);

			const trail = breadcrumbsOf(await openPage("page-1", "feature"));

			expect(trail.map((item) => item.label)).toEqual([
				"Pages",
				"Prototype: Sign in",
			]);
		});

		it("never looks a feature up for a page that is not a prototype", async () => {
			mocks.getAccessibleFrameById.mockResolvedValue({
				...prototype,
				sourceRunType: "workflow",
			});

			await openPage("page-1", "feature");

			expect(mocks.getPrototypeOriginForViewer).not.toHaveBeenCalled();
		});
	});
	it("does not open an inaccessible page", async () => {
		await expect(openPage("denied")).rejects.toThrow("NOT_FOUND");
	});
	it("requires sign-in and a resolved organization", async () => {
		mocks.getSession.mockResolvedValue(null);
		expect(await redirectTarget(() => openPage("page-1"))).toBe(
			"/auth/login",
		);
		mocks.getSession.mockResolvedValue({ user: { id: "user-1" } });
		mocks.getOrganizationBySlug.mockResolvedValue(null);
		expect(await redirectTarget(() => openWorkspace("docs-1"))).toBe(
			"/app",
		);
		expect(mocks.getAccessibleFrameById).not.toHaveBeenCalled();
	});
});
describe("compatibility links", () => {
	it("redirects old Libraries URLs to document Workspaces with the query intact", async () => {
		const route = await import(`${ORG}/libraries/[[...path]]/page`);
		expect(
			await redirectTarget(() =>
				route.default({
					params: Promise.resolve({
						organizationSlug: "example-org",
						path: ["docs-1"],
					}),
					searchParams: Promise.resolve({
						tab: "documents",
						tag: ["one", "two"],
					}),
				}),
			),
		).toBe(
			"/app/example-org/workspaces/docs-1?tab=documents&tag=one&tag=two",
		);
	});
	it("redirects the old Libraries list", async () => {
		const route = await import(`${ORG}/libraries/[[...path]]/page`);
		expect(
			await redirectTarget(() =>
				route.default({
					params: Promise.resolve({
						organizationSlug: "example-org",
					}),
					searchParams: Promise.resolve({}),
				}),
			),
		).toBe("/app/example-org/workspaces");
	});
	it("keeps retired account document links pointing to document Workspaces", async () => {
		const route = await import(
			"../../app/(saas)/app/(account)/workspaces/[[...path]]/page"
		);
		await route.default({
			params: Promise.resolve({ path: ["docs-1"] }),
			searchParams: Promise.resolve({ tab: "documents" }),
		});
		expect(mocks.redirectIntoOrganization).toHaveBeenCalledWith(
			"workspaces",
			["docs-1"],
			{ tab: "documents" },
		);
	});
});
