import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
/**
 * Tests for the Document Pipeline section of ProjectOverview.
 *
 * Covers the dynamic-sourcing + overflow behaviour (plan
 * docs/plans/2026-07-07-001-feat-document-pipeline-overflow-plan.md, U1/U2):
 * empty state, real titles + correct type labels, status badges, the 6-card
 * cap, and the "View More" -> Documents-tab navigation. Also that a row opens
 * its document: the rows used to be plain text, with no way into the document
 * they name.
 *
 * The two heavy child components are stubbed so the test isolates the section.
 * next-intl is mocked globally in apps/web/vitest.setup.ts.
 */

import { act, render as baseRender, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const { editDialogSectionRef } = vi.hoisted(() => ({
	editDialogSectionRef: { current: null as string | null },
}));

// The overview renders the page-tour compass directly now (it used to sit
// inside ProjectSectionHero, which this file mocked). The real button reads a
// feature flag from a provider this test does not mount.
vi.mock("@saas/get-started/components/PageTourButton", () => ({
	PageTourButton: () => null,
}));
vi.mock("../ProjectSectionEditDialog", () => ({
	ProjectSectionEditDialog: ({ section }: { section: string | null }) => {
		editDialogSectionRef.current = section;
		return section ? (
			<div data-testid="section-edit-dialog">{section}</div>
		) : null;
	},
}));
// The repository import panel reads its run through React Query; it has its
// own tests and shows nothing for a project that was never imported.
vi.mock("../rag-settings/ChunkingCheckPrompt", () => ({
	ChunkingCheckPrompt: () => null,
}));

vi.mock("../repository-import/RepositoryImportPanel", () => ({
	RepositoryImportPanel: () => null,
}));
const membership = vi.hoisted(() => vi.fn());
vi.mock("../overview/ProjectQuestions", () => ({
	ProjectQuestions: () => <div data-testid="open-questions" />,
}));
vi.mock("../overview/ProjectSourceProgress", () => ({
	ProjectSourceProgress: ({
		sourceCount,
		completeDocuments,
	}: {
		sourceCount: number;
		completeDocuments: number;
	}) => (
		<output data-testid="source-progress">
			{sourceCount} sources and {completeDocuments} documents
		</output>
	),
}));
// The pipeline rows link to their documents, and the link is built from the
// organization's route base.
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org_1",
		organizationSlug: "example-org",
		basePath: "/app/example-org",
		...membership(),
	}),
}));

const listMachines = vi.hoisted(() =>
	vi.fn().mockResolvedValue({ enabled: false, servers: [] }),
);
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		codingRuns: {
			remoteServers: {
				list: listMachines,
			},
		},
	},
}));
const render: typeof baseRender = (ui, options) =>
	baseRender(
		<QueryClientProvider client={new QueryClient()}>
			{ui}
		</QueryClientProvider>,
		options,
	);

import { dispatchReadinessItemAction } from "../../lib/readiness-actions";
import { ProjectOverview } from "../ProjectOverview";
import {
	NAVIGATE_TO_SETTINGS_TAB_EVENT,
	type NavigateToSettingsTabDetail,
} from "../settings-tab-navigation";

type Doc = {
	id: string;
	type: string;
	title: string;
	status: string;
	isActive?: boolean;
};

function makeProject(documents: Doc[]) {
	return {
		id: "p1",
		name: "Test Project",
		description: null,
		projectTypes: [] as string[],
		techStack: [] as string[],
		features: [] as string[],
		goals: null,
		documents,
		_count: { documents: documents.length, contexts: 0 },
	};
}

function renderOverview(
	documents: Doc[],
	onNavigateToTab?: (tabId: string) => void,
) {
	return render(
		<QueryClientProvider
			client={
				new QueryClient({
					defaultOptions: { queries: { retry: false } },
				})
			}
		>
			<ProjectOverview
				project={makeProject(documents)}
				projectId="p1"
				onNavigateToTab={onNavigateToTab}
			/>
		</QueryClientProvider>,
	);
}

describe("ProjectOverview — Document Pipeline", () => {
	it("shows an empty state when the project has no documents", () => {
		renderOverview([]);
		expect(screen.getByText("noDocuments")).toBeInTheDocument();
		expect(screen.queryByText("Documents ready")).toBeNull();
		expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /view more/i }),
		).not.toBeInTheDocument();
	});

	it("renders a card per document with its real title and correct type label", () => {
		renderOverview([
			{
				id: "d1",
				type: "PROPOSAL",
				title: "My Proposal Doc",
				status: "DRAFT",
			},
		]);
		expect(screen.getByText("My Proposal Doc")).toBeInTheDocument();
		expect(screen.getByText("Proposal")).toBeInTheDocument();
		// The old preset mislabelled PROPOSAL as "Frontend Design".
		expect(screen.queryByText("Frontend Design")).not.toBeInTheDocument();
	});

	it("shows the correct status badge for each document", () => {
		renderOverview([
			{ id: "d1", type: "PRD", title: "Ready Doc", status: "COMPLETE" },
			{
				id: "d2",
				type: "ARCHITECTURE",
				title: "Draft Doc",
				status: "DRAFT",
			},
		]);
		expect(screen.getByText("Ready")).toBeInTheDocument();
		expect(screen.getByText("Pending")).toBeInTheDocument();
	});

	it("renders all cards and no View More control at or below the threshold", () => {
		renderOverview([
			{ id: "d1", type: "PRD", title: "Alpha", status: "DRAFT" },
			{ id: "d2", type: "ARCHITECTURE", title: "Beta", status: "DRAFT" },
			{ id: "d3", type: "USER_STORY", title: "Gamma", status: "DRAFT" },
		]);
		expect(screen.getByText("Alpha")).toBeInTheDocument();
		expect(screen.getByText("Beta")).toBeInTheDocument();
		expect(screen.getByText("Gamma")).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /view more/i }),
		).not.toBeInTheDocument();
	});

	it("caps at 6 cards and shows a View More control when there are more", () => {
		const docs: Doc[] = Array.from({ length: 8 }, (_, i) => ({
			id: `d-${i}`,
			type: "GENERAL",
			title: `Doc ${i}`,
			status: "DRAFT",
		}));
		renderOverview(docs);

		// Same-type docs keep input order, so the first 6 are visible.
		expect(screen.getByText("Doc 0")).toBeInTheDocument();
		expect(screen.getByText("Doc 5")).toBeInTheDocument();
		expect(screen.queryByText("Doc 6")).not.toBeInTheDocument();
		expect(screen.queryByText("Doc 7")).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /view more/i }),
		).toBeInTheDocument();
	});

	it("navigates to the Documents tab when View More is clicked", async () => {
		const onNavigateToTab = vi.fn();
		const docs: Doc[] = Array.from({ length: 8 }, (_, i) => ({
			id: `d-${i}`,
			type: "GENERAL",
			title: `Doc ${i}`,
			status: "DRAFT",
		}));
		renderOverview(docs, onNavigateToTab);

		await userEvent.click(
			screen.getByRole("button", { name: /view more/i }),
		);
		expect(onNavigateToTab).toHaveBeenCalledWith("documents");
	});

	it("shows the Active badge for in-flight documents", () => {
		renderOverview([
			{
				id: "d1",
				type: "PRD",
				title: "Generating Doc",
				status: "GENERATING",
			},
			{
				id: "d2",
				type: "ARCHITECTURE",
				title: "In Progress Doc",
				status: "IN_PROGRESS",
			},
		]);
		expect(screen.getAllByText("Active")).toHaveLength(2);
	});

	it("renders all six cards with no View More at exactly the threshold", () => {
		const docs: Doc[] = Array.from({ length: 6 }, (_, i) => ({
			id: `d-${i}`,
			type: "GENERAL",
			title: `Doc ${i}`,
			status: "DRAFT",
		}));
		renderOverview(docs);
		for (let i = 0; i < 6; i++) {
			expect(screen.getByText(`Doc ${i}`)).toBeInTheDocument();
		}
		expect(
			screen.queryByRole("button", { name: /view more/i }),
		).not.toBeInTheDocument();
	});
});

describe("ProjectOverview — opening a document from the pipeline", () => {
	it("links each row to its document", () => {
		renderOverview([
			{
				id: "d1",
				type: "PROPOSAL",
				title: "Project Proposal",
				status: "COMPLETE",
			},
			{ id: "d2", type: "PRD", title: "Draft Doc", status: "DRAFT" },
		]);

		expect(
			screen.getByRole("link", { name: /Project Proposal/ }),
		).toHaveAttribute("href", "/app/example-org/projects/p1/documents/d1");
		expect(screen.getByRole("link", { name: /Draft Doc/ })).toHaveAttribute(
			"href",
			"/app/example-org/projects/p1/documents/d2",
		);
	});

	it("does not link a document whose generation failed, which may have nothing to open", () => {
		renderOverview([
			{ id: "d1", type: "PRD", title: "Failed Doc", status: "FAILED" },
		]);

		expect(screen.getByText("Failed Doc")).toBeInTheDocument();
		expect(screen.queryByRole("link")).not.toBeInTheDocument();
	});

	it("renders a quiet Agent runtime summary bar and deep-links Manage remote servers directly to Settings -> Agent Runtime", async () => {
		const onNavigateToTab = vi.fn();
		const settingsEvents: NavigateToSettingsTabDetail[] = [];
		const onSettingsEvent = (event: Event) => {
			settingsEvents.push(
				(event as CustomEvent<NavigateToSettingsTabDetail>).detail,
			);
		};
		window.addEventListener(
			NAVIGATE_TO_SETTINGS_TAB_EVENT,
			onSettingsEvent,
		);

		try {
			renderOverview([], onNavigateToTab);

			expect(
				screen.getByRole("region", { name: "Agent runtime" }),
			).toBeInTheDocument();

			await userEvent.click(
				screen.getByRole("button", { name: /Manage remote servers/i }),
			);

			expect(onNavigateToTab).toHaveBeenCalledWith("settings");
			expect(
				sessionStorage.getItem("fabric-project-settings-tab-p1"),
			).toBe("agent-runtime");
			expect(settingsEvents).toEqual([
				{ projectId: "p1", settingsTab: "agent-runtime" },
			]);
		} finally {
			window.removeEventListener(
				NAVIGATE_TO_SETTINGS_TAB_EVENT,
				onSettingsEvent,
			);
			sessionStorage.clear();
		}
	});

	it("opens ProjectSectionEditDialog immediately when a Readiness direct action targets features or techStack", () => {
		renderOverview([]);
		expect(
			screen.queryByTestId("section-edit-dialog"),
		).not.toBeInTheDocument();

		act(() => {
			dispatchReadinessItemAction(
				"p1",
				{ kind: "tab", tab: "overview" },
				"feature-snapshot",
			);
		});
		expect(editDialogSectionRef.current).toBe("features");
		expect(screen.getByTestId("section-edit-dialog")).toHaveTextContent(
			"features",
		);
	});
});

// The stateful Overview (Fizzy #2188) has its own tests; here it is a stub, so
// these cases pin only how this page branches on the rollout flag.
const { shapeSectionProps } = vi.hoisted(() => ({
	shapeSectionProps: { current: null as Record<string, unknown> | null },
}));
vi.mock("../overview/OverviewShapeSection", () => ({
	OverviewShapeSection: (props: Record<string, unknown>) => {
		shapeSectionProps.current = props;
		return <div data-testid="overview-shape-section" />;
	},
}));

function renderWithFlag(overviewRefreshEnabled: boolean | undefined) {
	const project = { ...makeProject([]), overviewRefreshEnabled };
	return render(<ProjectOverview project={project} projectId="p1" />);
}

describe("ProjectOverview — stateful Overview flag (Fizzy #2188)", () => {
	it("renders today's About block and no stateful section while the flag is off", () => {
		shapeSectionProps.current = null;
		renderWithFlag(false);
		expect(
			screen.getByRole("button", { name: /About this project/ }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Edit project brief" }),
		).toBeInTheDocument();
		expect(
			screen.queryByTestId("overview-shape-section"),
		).not.toBeInTheDocument();
		expect(shapeSectionProps.current).toBeNull();
	});

	it("renders the stateful section in place of the About block while the flag is on", () => {
		const { container } = renderWithFlag(true);
		expect(
			screen.getByTestId("overview-shape-section"),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /About this project/ }),
		).not.toBeInTheDocument();
		expect(shapeSectionProps.current).toMatchObject({ projectId: "p1" });
		// The three tour anchors of the status band stay where they are.
		for (const anchor of [
			"overview-readiness",
			"overview-metrics",
			"overview-pipeline",
		]) {
			expect(
				container.querySelector(`[data-onboarding-target="${anchor}"]`),
			).not.toBeNull();
		}
	});

	it("leaves readiness edit requests to the stateful section while the flag is on", () => {
		editDialogSectionRef.current = null;
		renderWithFlag(true);
		act(() => {
			dispatchReadinessItemAction(
				"p1",
				{ kind: "tab", tab: "overview" },
				"tech-stack",
			);
		});
		expect(editDialogSectionRef.current).toBeNull();
		expect(
			screen.queryByTestId("section-edit-dialog"),
		).not.toBeInTheDocument();
		sessionStorage.clear();
	});
});

it("shows the saved machine on a new browser", async () => {
	listMachines.mockResolvedValueOnce({
		enabled: true,
		preferredServerId: "runner",
		servers: [{ id: "runner", name: "Office laptop", scope: "PRIVATE" }],
	});
	render(
		<ProjectOverview
			project={makeProject([])}
			projectId="p1"
			organizationId="example-org"
		/>,
	);
	expect(await screen.findByText("Office laptop · Personal")).toBeVisible();
});

describe("project source status", () => {
	it.each([
		{ member: {}, projectId: "p1", visible: true },
		{ member: { isGuest: true }, projectId: "p1", visible: false },
		{
			member: { isResolvingOrganization: true },
			projectId: "p1",
			visible: false,
		},
		{ member: { userRole: undefined }, projectId: "p1", visible: false },
		{
			member: { organizationId: "another-org" },
			projectId: "p1",
			visible: false,
		},
		{ member: {}, projectId: "another-project", visible: false },
	])(
		"only shows status in a resolved project membership %j",
		({ member, projectId, visible }) => {
			membership.mockReturnValue({
				userRole: "member",
				isGuest: false,
				isResolvingOrganization: false,
				...member,
			});
			const project = makeProject([
				{
					id: "doc",
					type: "GENERAL",
					title: "Example",
					status: "COMPLETE",
				},
			]);
			project._count.contexts = 2;
			const view = (
				visibleTabs: ("context" | "documents" | "test-cases")[],
			) => (
				<ProjectOverview
					project={project}
					projectId={projectId}
					organizationId="org_1"
					visibleTabs={visibleTabs}
				/>
			);
			const client = new QueryClient();
			const { rerender } = baseRender(view([]), {
				wrapper: ({ children }) => (
					<QueryClientProvider client={client}>
						{children}
					</QueryClientProvider>
				),
			});
			expect(screen.queryByTestId("source-progress")).toBeNull();
			expect(screen.queryByTestId("open-questions")).toBeNull();
			rerender(view(["context", "test-cases"]));
			expect(screen.queryByText("Example")).toBeNull();
			expect(Boolean(screen.queryByTestId("open-questions"))).toBe(
				visible,
			);
			if (visible) {
				expect(screen.getByTestId("source-progress")).toHaveTextContent(
					"2 sources and 0 documents",
				);
				rerender(view(["context", "documents"]));
				expect(screen.getByTestId("source-progress")).toHaveTextContent(
					"2 sources and 1 documents",
				);
			} else {
				expect(screen.queryByTestId("source-progress")).toBeNull();
			}
			membership.mockReset();
		},
	);
});
