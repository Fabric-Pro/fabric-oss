/**
 * The stateful "About this project" block (Fizzy #2188): states, the
 * never-refreshed view, the review control, goals, item editing through item
 * commands, deep links, tour anchors and keyboard reachability.
 *
 * Copy resolves against the real `en.json`, so a missing key fails here.
 */

import { ORPCError } from "@orpc/client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import * as axeMatchers from "vitest-axe/matchers";
import {
	COMPLETED_RUN,
	makeDeciderView,
	makeFlag,
	makeItem,
	makeProject,
	makeRecommendation,
	makeView,
	PROJECT_ID,
} from "./overview-fixtures";

expect.extend(axeMatchers);

const api = vi.hoisted(() => ({
	get: vi.fn(),
	getRefreshRun: vi.fn(),
	startRefresh: vi.fn(),
	addItem: vi.fn(),
	editItemText: vi.fn(),
	classifyItem: vi.fn(),
	setGoalHorizon: vi.fn(),
	removeItem: vi.fn(),
	decide: vi.fn(),
	toastError: vi.fn(),
	editDialogSection: { current: null as string | null },
}));

vi.mock("next-intl", async (importOriginal) => {
	const actual = await importOriginal<typeof import("next-intl")>();
	const { default: en } = await import("@repo/i18n/translations/en.json");
	return {
		...actual,
		useTranslations: (namespace: string) =>
			actual.createTranslator({ locale: "en", messages: en, namespace }),
		useFormatter: () => ({
			dateTime: (d: Date) => d.toISOString(),
			relativeTime: (d: Date) => d.toISOString(),
			number: (n: number) => String(n),
		}),
	};
});

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			// Only its query key is used, to invalidate after a write.
			get: vi.fn(),
			overview: {
				get: api.get,
				getRefreshRun: api.getRefreshRun,
				startRefresh: api.startRefresh,
				addItem: api.addItem,
				editItemText: api.editItemText,
				classifyItem: api.classifyItem,
				setGoalHorizon: api.setGoalHorizon,
				removeItem: api.removeItem,
				decideRecommendations: api.decide,
			},
		},
	},
}));

vi.mock("sonner", () => ({
	toast: { error: api.toastError, success: vi.fn() },
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org_1",
		organizationSlug: "example-org",
		basePath: "/app/example-org",
	}),
}));

vi.mock("../../ProjectSectionEditDialog", () => ({
	ProjectSectionEditDialog: ({ section }: { section: string | null }) => {
		api.editDialogSection.current = section;
		return section ? (
			<div data-testid="section-edit-dialog">{section}</div>
		) : null;
	},
}));

import { requestReadinessAction } from "../../../lib/readiness-actions";
import {
	OVERVIEW_REVIEW_PANEL_ID,
	OverviewShapeSection,
} from "../OverviewShapeSection";

function renderSection(
	options: { project?: ReturnType<typeof makeProject> } = {},
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
	const utils = render(
		<QueryClientProvider client={queryClient}>
			<OverviewShapeSection
				project={options.project ?? makeProject()}
				projectId={PROJECT_ID}
			/>
		</QueryClientProvider>,
	);
	return { ...utils, invalidateQueries };
}

/** A project with documents: the block starts folded, as today. */
const foldedProject = () =>
	makeProject({ documents: [{ status: "COMPLETE" }] });

beforeEach(() => {
	vi.clearAllMocks();
	window.localStorage.clear();
	window.sessionStorage.clear();
	api.editDialogSection.current = null;
});

afterEach(() => {
	window.history.replaceState(null, "", "/");
});

describe("OverviewShapeSection — never refreshed (Fizzy #2188)", () => {
	it("shows existing content as Not classified with the invitation, and Refresh now for an editor", async () => {
		api.get.mockResolvedValue(
			makeView({
				sections: {
					goals: {
						items: [makeItem("goals", "Ship v1")],
						recommendedAdditions: [],
					},
					featureSnapshot: {
						items: [makeItem("featureSnapshot", "Search")],
						recommendedAdditions: [],
					},
					techStack: {
						items: [makeItem("techStack", "TypeScript")],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		renderSection();

		expect(
			await screen.findByTestId("overview-refresh-invitation"),
		).toHaveTextContent("This Overview has not been refreshed yet");
		expect(screen.getAllByText("Not classified")).toHaveLength(3);
		expect(screen.getByText("Not refreshed yet")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /Refresh now/ }),
		).toBeInTheDocument();
		// Opening the Overview never starts a refresh.
		expect(api.startRefresh).not.toHaveBeenCalled();
	});

	it("shows a Viewer the same content and invitation but no Refresh now and no item actions", async () => {
		api.get.mockResolvedValue(
			makeView({
				canDecide: false,
				refreshMode: {
					mode: "DO_BOTH",
					isDefault: true,
					canChange: false,
				},
				recommendations: { access: "count_only" },
				sections: {
					goals: { items: [], recommendedAdditions: [] },
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: {
						items: [makeItem("techStack", "TypeScript")],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		renderSection();

		expect(
			await screen.findByTestId("overview-refresh-invitation"),
		).toHaveTextContent("until someone who edits the project refreshes");
		expect(screen.getByText("Not classified")).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /Refresh now/ }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /Actions for/ }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /Add to/ }),
		).not.toBeInTheDocument();
	});

	it("keeps the never-refreshed view after a failed first attempt and shows the failure", async () => {
		api.get.mockResolvedValue(
			makeView({
				sections: {
					goals: { items: [], recommendedAdditions: [] },
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: {
						items: [makeItem("techStack", "TypeScript")],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
				failedRun: {
					...COMPLETED_RUN,
					id: "run-failed",
					status: "FAILED",
					completedAt: new Date("2026-12-01T10:02:00.000Z"),
					errorCode: "PROVIDER_ERROR",
				},
			}),
		);
		renderSection();

		const failure = await screen.findByTestId("overview-refresh-failure");
		expect(failure).toHaveTextContent("The first refresh failed");
		expect(failure).toHaveTextContent("The AI provider returned an error.");
		expect(
			within(failure).getByRole("button", { name: "Try again" }),
		).toBeInTheDocument();
		expect(
			screen.getByTestId("overview-refresh-invitation"),
		).toBeInTheDocument();
		expect(screen.getByText("TypeScript")).toBeInTheDocument();
		expect(screen.getByText("Not classified")).toBeInTheDocument();
	});
});

describe("OverviewShapeSection — states (Fizzy #2188)", () => {
	it("renders each of the seven states as text, each with an icon of its own", async () => {
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				sections: {
					goals: { items: [], recommendedAdditions: [] },
					featureSnapshot: {
						items: [
							makeItem("featureSnapshot", "Billing", {
								classification: "AS_IS",
								displayState: "AS_IS",
							}),
							makeItem("featureSnapshot", "Offline mode", {
								classification: "TO_BE",
								displayState: "TO_BE",
							}),
							makeItem("featureSnapshot", "Export", {
								displayState: "CONFLICTING",
								pendingFlags: ["CONFLICTING"],
							}),
						],
						recommendedAdditions: [
							{
								recommendationId: "rec-1",
								label: "Audit log",
								displayState: "RECOMMENDED",
								proposedClassification: "TO_BE",
								proposedHorizon: null,
							},
						],
					},
					techStack: {
						items: [
							makeItem("techStack", "Redis", {
								displayState: "STALE",
								pendingFlags: ["STALE"],
							}),
							makeItem("techStack", "Kafka", {
								displayState: "INSUFFICIENT_CONTEXT",
							}),
							makeItem("techStack", "Go"),
						],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		const { container } = renderSection();
		await screen.findByText("Billing");

		const labels = [
			"As Is",
			"To Be",
			"Recommended",
			"Conflicting",
			"Stale / Needs Review",
			"Insufficient Context",
			"Not classified",
		];
		const iconClasses = new Set<string>();
		for (const label of labels) {
			const badge = screen.getByText(label, {
				selector: "[data-display-state]",
			});
			const icon = badge.querySelector("svg");
			expect(icon, `${label} has no icon`).not.toBeNull();
			iconClasses.add(icon?.getAttribute("class") ?? "");
		}
		// Seven different icons: the states stay apart with colour removed.
		expect(iconClasses.size).toBe(7);
		// A recommended addition shows what it would be stored as.
		expect(screen.getByText("Proposed as To Be")).toBeInTheDocument();
		expect(container).toBeTruthy();
	});
});

describe("OverviewShapeSection — review control (Fizzy #2188)", () => {
	it("shows the review and flagged counts while folded, and opens the block at the review panel with its cards", async () => {
		api.get.mockResolvedValue(
			makeDeciderView(
				{
					undecided: [
						makeRecommendation(),
						makeRecommendation({
							id: "rec-2",
							proposedValue: {
								kind: "ADD_ITEM",
								item: {
									label: "Kafka",
									classification: "TO_BE",
								},
							},
						}),
						makeFlag({
							flagType: "STALE",
							conflictSubject: "TEXT",
						}),
					],
				},
				{
					sections: {
						goals: { items: [], recommendedAdditions: [] },
						featureSnapshot: {
							items: [],
							recommendedAdditions: [],
						},
						techStack: {
							items: [
								makeItem("techStack", "Redis", {
									displayState: "STALE",
									pendingFlags: ["STALE"],
								}),
							],
							recommendedAdditions: [],
						},
						projectTypes: { items: [], recommendedAdditions: [] },
					},
				},
			),
		);
		renderSection({ project: foldedProject() });

		const control = await screen.findByRole("button", {
			name: "3 to review · 1 flagged",
		});
		const fold = screen.getByRole("button", { name: /About this project/ });
		expect(fold).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("article")).not.toBeInTheDocument();

		await userEvent.click(control);

		expect(fold).toHaveAttribute("aria-expanded", "true");
		const panel = document.getElementById(OVERVIEW_REVIEW_PANEL_ID);
		expect(panel).not.toBeNull();
		await waitFor(() => expect(document.activeElement).toBe(panel));
		expect(
			within(panel as HTMLElement).getAllByRole("article"),
		).toHaveLength(3);
		expect(
			within(panel as HTMLElement).getByRole("article", {
				name: "PostgreSQL",
			}),
		).toBeVisible();
		expect(
			within(panel as HTMLElement).getByRole("article", {
				name: "Check: Redis",
			}),
		).toBeVisible();
	});

	it("shows only the pending count to someone who cannot decide", async () => {
		api.get.mockResolvedValue(
			makeView({
				canDecide: false,
				lastCompletedRun: COMPLETED_RUN,
				undecidedCount: 2,
				recommendations: { access: "count_only" },
			}),
		);
		renderSection();

		const panel = await waitFor(() => {
			const element = document.getElementById(OVERVIEW_REVIEW_PANEL_ID);
			expect(element).not.toBeNull();
			return element as HTMLElement;
		});
		expect(panel).toHaveTextContent(
			"2 recommendations pending review by a project editor.",
		);
	});
});

describe("OverviewShapeSection — goals (Fizzy #2188)", () => {
	it("clamps a multi-paragraph legacy goal behind an expander and groups it under Unspecified", async () => {
		const legacy =
			"Launch the example product to the first pilot customers.\n\nKeep the onboarding under ten minutes.";
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				sections: {
					goals: {
						items: [
							makeItem("goals", "Keep uptime high", {
								horizon: "CURRENT",
								classification: "AS_IS",
								displayState: "AS_IS",
							}),
							makeItem("goals", legacy, {
								horizon: "UNSPECIFIED",
							}),
						],
						recommendedAdditions: [],
					},
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: { items: [], recommendedAdditions: [] },
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		renderSection();

		const text = await screen.findByText(
			(_, element) =>
				element?.tagName === "P" && element.textContent === legacy,
		);
		expect(text).toHaveAttribute("data-clamped", "true");
		expect(text).toHaveClass("line-clamp-2");

		// Grouped in the shared horizon order, Unspecified last.
		const headings = screen
			.getAllByRole("heading", { level: 4 })
			.map((heading) => heading.textContent);
		expect(headings).toEqual(["Current / Ongoing", "Unspecified"]);

		await userEvent.click(
			screen.getByRole("button", { name: "Show the full goal" }),
		);
		expect(text).toHaveAttribute("data-clamped", "false");
		expect(text).not.toHaveClass("line-clamp-2");
	});
});

describe("OverviewShapeSection — item editing (Fizzy #2188)", () => {
	it("sends the read revision with a text edit and rereads the Overview when someone else changed the item", async () => {
		const item = makeItem("techStack", "Postgres", { revision: 4 });
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				sections: {
					goals: { items: [], recommendedAdditions: [] },
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: { items: [item], recommendedAdditions: [] },
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		api.editItemText.mockRejectedValue(
			new ORPCError("CONFLICT", {
				data: { code: "OVERVIEW_ITEM_CHANGED", revision: 5 },
			}),
		);
		const { invalidateQueries } = renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: "Actions for Postgres" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Edit" }),
		);
		const field = await screen.findByLabelText("Text");
		await userEvent.clear(field);
		await userEvent.type(field, "PostgreSQL 16");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(api.editItemText).toHaveBeenCalledWith({
				projectId: PROJECT_ID,
				item: { itemId: item.itemId },
				label: "PostgreSQL 16",
				expectedRevision: 4,
			}),
		);
		await waitFor(() =>
			expect(api.toastError).toHaveBeenCalledWith(
				"Someone else changed this item. The Overview was reloaded; check it and try again.",
			),
		);
		// The Overview, projects.get and readiness are reread.
		await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
		expect(invalidateQueries).toHaveBeenCalledWith({
			queryKey: orpc.projects.get.key(),
		});
		// The editor closes: resending the stale revision could never succeed,
		// and the reread item is what to edit next.
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(api.editItemText).toHaveBeenCalledTimes(1);
	});

	it("addresses an entry with no item yet by section, exact label and ordinal", async () => {
		const entry = makeItem("featureSnapshot", " Search ", {
			itemId: null,
			revision: null,
			address: {
				section: "featureSnapshot",
				label: " Search ",
				ordinal: 1,
			},
		});
		api.get.mockResolvedValue(
			makeView({
				sections: {
					goals: { items: [], recommendedAdditions: [] },
					featureSnapshot: {
						items: [entry],
						recommendedAdditions: [],
					},
					techStack: { items: [], recommendedAdditions: [] },
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		api.classifyItem.mockResolvedValue({});
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Actions for\s+Search/ }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Mark As Is" }),
		);
		await waitFor(() =>
			expect(api.classifyItem).toHaveBeenCalledWith({
				projectId: PROJECT_ID,
				item: {
					section: "featureSnapshot",
					label: " Search ",
					ordinal: 1,
				},
				classification: "AS_IS",
			}),
		);
	});

	it("returns focus to the item menu's trigger when the menu closes", async () => {
		api.get.mockResolvedValue(
			makeView({
				sections: {
					goals: { items: [], recommendedAdditions: [] },
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: {
						items: [makeItem("techStack", "Go")],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		renderSection();

		const trigger = await screen.findByRole("button", {
			name: "Actions for Go",
		});
		trigger.focus();
		await userEvent.keyboard("{Enter}");
		expect(await screen.findByRole("menu")).toBeInTheDocument();
		await userEvent.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByRole("menu")).not.toBeInTheDocument(),
		);
		expect(document.activeElement).toBe(trigger);
	});
});

describe("OverviewShapeSection — races and focus (Fizzy #2188)", () => {
	const withTechStack = (labels: string[]) =>
		makeView({
			sections: {
				goals: { items: [], recommendedAdditions: [] },
				featureSnapshot: { items: [], recommendedAdditions: [] },
				techStack: {
					items: labels.map((label) => makeItem("techStack", label)),
					recommendedAdditions: [],
				},
				projectTypes: { items: [], recommendedAdditions: [] },
			},
		});

	function deferred<T>() {
		let resolve!: (value: T) => void;
		const promise = new Promise<T>((r) => {
			resolve = r;
		});
		return { promise, resolve };
	}

	it("returns focus to the item menu's trigger after a command from it, Fizzy #2188", async () => {
		api.get.mockResolvedValue(withTechStack(["Go"]));
		const classified = deferred<unknown>();
		api.classifyItem.mockReturnValue(classified.promise);
		renderSection();

		const trigger = await screen.findByRole("button", {
			name: "Actions for Go",
		});
		await userEvent.click(trigger);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Mark As Is" }),
		);

		await waitFor(() => expect(api.classifyItem).toHaveBeenCalledTimes(1));
		await waitFor(() =>
			expect(screen.queryByRole("menu")).not.toBeInTheDocument(),
		);
		// Still pending: focus is back on the trigger, which says it is busy.
		expect(document.activeElement).toBe(trigger);
		expect(trigger).toHaveAttribute("aria-disabled", "true");
		// A busy trigger does not open its menu.
		await userEvent.click(trigger);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();

		await act(async () => {
			classified.resolve({});
		});
		await waitFor(() =>
			expect(trigger).not.toHaveAttribute("aria-disabled", "true"),
		);
		expect(document.activeElement).toBe(trigger);
	});

	it("sends the revision each menu command read, so a concurrent change is refused, Fizzy #2188", async () => {
		api.get.mockResolvedValue(
			makeView({
				sections: {
					goals: {
						items: [makeItem("goals", "Ship", { revision: 4 })],
						recommendedAdditions: [],
					},
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: {
						items: [makeItem("techStack", "Go", { revision: 7 })],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		api.classifyItem.mockResolvedValue({});
		api.setGoalHorizon.mockResolvedValue({});
		api.removeItem.mockResolvedValue({});
		renderSection();

		const choose = async (
			trigger: RegExp,
			item: string | RegExp,
			role: "menuitem" | "menuitemradio" = "menuitem",
		) => {
			const button = await screen.findByRole("button", { name: trigger });
			await waitFor(() =>
				expect(button).not.toHaveAttribute("aria-disabled", "true"),
			);
			await userEvent.click(button);
			await userEvent.click(
				await screen.findByRole(role, { name: item }),
			);
		};

		await choose(/Actions for Go/, "Mark As Is");
		await waitFor(() =>
			expect(api.classifyItem).toHaveBeenCalledWith(
				expect.objectContaining({ expectedRevision: 7 }),
			),
		);
		await choose(/Actions for Go/, /Remove/);
		await waitFor(() =>
			expect(api.removeItem).toHaveBeenCalledWith(
				expect.objectContaining({ expectedRevision: 7 }),
			),
		);
		await choose(/Actions for Ship/, "Short-Term", "menuitemradio");
		await waitFor(() =>
			expect(api.setGoalHorizon).toHaveBeenCalledWith(
				expect.objectContaining({ expectedRevision: 4 }),
			),
		);
	});

	it("keeps the item menu busy until the Overview is reread after a command, Fizzy #2188", async () => {
		api.get.mockResolvedValue(withTechStack(["Go"]));
		api.classifyItem.mockResolvedValue({});
		renderSection();

		const trigger = await screen.findByRole("button", {
			name: "Actions for Go",
		});
		// The reread after the command hangs: the page's revision is still old.
		const reread = deferred<unknown>();
		api.get.mockReturnValue(reread.promise);
		await userEvent.click(trigger);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Mark As Is" }),
		);
		await waitFor(() => expect(api.classifyItem).toHaveBeenCalledTimes(1));

		// A second command now would send the revision the first one moved.
		await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
		expect(trigger).toHaveAttribute("aria-disabled", "true");

		await act(async () => {
			reread.resolve(withTechStack(["Go"]));
		});
		await waitFor(() =>
			expect(trigger).not.toHaveAttribute("aria-disabled", "true"),
		);
	});

	it("keeps the item menu busy until the Overview is reread after a decision, Fizzy #2188", async () => {
		const view = makeDeciderView(
			{ undecided: [makeRecommendation()] },
			{ sections: withTechStack(["Go"]).sections },
		);
		api.get.mockResolvedValue(view);
		api.decide.mockResolvedValue({
			results: [
				{
					recommendationId: "rec-1",
					outcome: "APPLIED",
					section: "techStack",
					itemId: "item-rec-1",
					classification: "TO_BE",
					confirmedAsCurrent: false,
					edited: false,
				},
			],
			columnsWritten: [],
			briefWritten: false,
		});
		renderSection();

		const trigger = await screen.findByRole("button", {
			name: "Actions for Go",
		});
		// Accepting moves item revisions; the reread that brings them hangs.
		const reread = deferred<unknown>();
		api.get.mockReturnValue(reread.promise);
		await userEvent.click(
			within(
				await screen.findByRole("article", { name: "PostgreSQL" }),
			).getByRole("button", { name: "Accept" }),
		);
		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
		expect(trigger).toHaveAttribute("aria-disabled", "true");

		await act(async () => {
			reread.resolve(view);
		});
		await waitFor(() =>
			expect(trigger).not.toHaveAttribute("aria-disabled", "true"),
		);
	});

	it("keeps an editor opened while an earlier save was pending, Fizzy #2188", async () => {
		api.get.mockResolvedValue(withTechStack([]));
		const added = deferred<unknown>();
		api.addItem.mockReturnValue(added.promise);
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: "Add to Tech Stack" }),
		);
		await userEvent.type(await screen.findByLabelText("Text"), "Go");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(api.addItem).toHaveBeenCalledTimes(1));
		await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);

		await userEvent.click(
			screen.getByRole("button", { name: "Add to Goals" }),
		);
		const goals = await screen.findByRole("dialog", {
			name: "Add to Goals",
		});
		await userEvent.type(within(goals).getByLabelText("Text"), "Ship v1");
		const readsBefore = api.get.mock.calls.length;
		await act(async () => {
			added.resolve({});
		});

		// The first save ran to its end: it rereads the Overview.
		await waitFor(() =>
			expect(api.get.mock.calls.length).toBeGreaterThan(readsBefore),
		);
		expect(
			screen.getByRole("dialog", { name: "Add to Goals" }),
		).toBeInTheDocument();
		expect(within(goals).getByLabelText("Text")).toHaveValue("Ship v1");
	});

	it("says whether the folded chips are shown, Fizzy #2188", async () => {
		api.get.mockResolvedValue(
			withTechStack(Array.from({ length: 9 }, (_, i) => `Tool ${i}`)),
		);
		renderSection();

		const toggle = await screen.findByRole("button", { name: "+1 more" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		await userEvent.click(toggle);
		expect(
			screen.getByRole("button", { name: "Show fewer" }),
		).toHaveAttribute("aria-expanded", "true");
	});
});

describe("OverviewShapeSection — deep links (Fizzy #2188)", () => {
	it("opens the item editor of the section a ?edit= link names", async () => {
		window.history.replaceState(null, "", "/?tab=overview&edit=features");
		api.get.mockResolvedValue(makeView());
		renderSection({ project: foldedProject() });

		expect(
			await screen.findByRole("dialog", {
				name: "Add to Feature Snapshot",
			}),
		).toBeInTheDocument();
		// The dialog is modal, so the page behind it is hidden from the tree.
		expect(
			screen.getByRole("button", {
				name: /About this project/,
				hidden: true,
			}),
		).toHaveAttribute("aria-expanded", "true");
		expect(window.location.search).not.toContain("edit=");
	});

	it("opens the Brief dialog for ?edit=description", async () => {
		window.history.replaceState(null, "", "/?edit=description");
		api.get.mockResolvedValue(makeView());
		renderSection();

		expect(
			await screen.findByTestId("section-edit-dialog"),
		).toHaveTextContent("description");
	});

	it("opens the item editor for a readiness edit-overview action", async () => {
		api.get.mockResolvedValue(makeView());
		renderSection();
		await screen.findByText("Not refreshed yet");

		act(() => {
			requestReadinessAction(PROJECT_ID, {
				kind: "edit-overview",
				section: "techStack",
			});
		});
		expect(
			await screen.findByRole("dialog", { name: "Add to Tech Stack" }),
		).toBeInTheDocument();
	});
});

describe("OverviewShapeSection — tour anchors and accessibility (Fizzy #2188)", () => {
	it("keeps the tech stack and feature snapshot anchors while the Overview loads", () => {
		api.get.mockReturnValue(new Promise(() => undefined));
		const { container } = renderSection();
		expect(
			screen.getByRole("button", { name: /About this project/ }),
		).toHaveAttribute("aria-expanded", "true");
		for (const anchor of [
			"overview-tech-stack",
			"overview-feature-snapshot",
		]) {
			expect(
				container.querySelector(`[data-onboarding-target="${anchor}"]`),
			).not.toBeNull();
		}
	});

	it("keeps the tech stack and feature snapshot anchors folded and open", async () => {
		api.get.mockResolvedValue(
			makeView({ lastCompletedRun: COMPLETED_RUN }),
		);
		const { container } = renderSection({ project: foldedProject() });
		await screen.findByText(/Last refreshed/);

		const anchors = () =>
			["overview-tech-stack", "overview-feature-snapshot"].map((anchor) =>
				container.querySelector(`[data-onboarding-target="${anchor}"]`),
			);
		expect(anchors().every(Boolean)).toBe(true);

		await userEvent.click(
			screen.getByRole("button", { name: /About this project/ }),
		);
		expect(anchors().every(Boolean)).toBe(true);
	});

	it("reaches every control by keyboard and has no axe violations", async () => {
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				undecidedCount: 1,
				sections: {
					goals: {
						items: [makeItem("goals", "Ship v1")],
						recommendedAdditions: [],
					},
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: {
						items: [makeItem("techStack", "Go")],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			}),
		);
		const { container } = renderSection();
		await screen.findByText("Go");

		const expected = [
			screen.getByRole("button", { name: /About this project/ }),
			screen.getByRole("button", { name: "1 to review · 0 flagged" }),
			screen.getByRole("button", { name: /Refresh now/ }),
			screen.getByRole("button", {
				name: "Refresh once with another mode",
			}),
			screen.getByRole("button", { name: "Edit project brief" }),
			screen.getByRole("button", { name: "Add to Goals" }),
			screen.getByRole("button", { name: "Actions for Ship v1" }),
			screen.getByRole("button", { name: "Actions for Go" }),
		];
		const reached = new Set<Element>();
		for (let i = 0; i < 30; i++) {
			await userEvent.tab();
			if (document.activeElement) {
				reached.add(document.activeElement);
			}
		}
		for (const control of expected) {
			expect(reached.has(control), control.textContent ?? "").toBe(true);
		}

		expect(await axe(container)).toHaveNoViolations();
	});
});

describe("OverviewShapeSection — section notices (Fizzy #2188)", () => {
	const withOutcomes = (canChange: boolean) =>
		makeView({
			canDecide: true,
			refreshMode: { mode: "DO_BOTH", isDefault: true, canChange },
			lastCompletedRun: COMPLETED_RUN,
			sectionOutcomes: {
				refreshedAt: new Date("2026-12-01T10:05:00.000Z"),
				outcomes: {
					brief: { outcome: "BRIEF_TOO_THIN" },
					goals: { outcome: "DETERMINED" },
					featureSnapshot: {
						outcome: "INSUFFICIENT_CONTEXT",
						reasons: ["no-documents"],
					},
					techStack: {
						outcome: "INSUFFICIENT_CONTEXT",
						reasons: ["not-connected"],
					},
					projectTypes: { outcome: "NOT_ATTEMPTED" },
				},
			},
		});

	it("names the missing source with the refresh time and links to its setup", async () => {
		api.get.mockResolvedValue(withOutcomes(true));
		renderSection();

		const tech = await screen.findByTestId("overview-notice-techStack");
		expect(tech).toHaveTextContent("2026-12-01T10:05:00.000Z");
		expect(tech).toHaveTextContent("No repository is connected.");
		expect(
			within(tech).getByRole("button", {
				name: "Open repository settings",
			}),
		).toBeInTheDocument();
		expect(
			within(
				screen.getByTestId("overview-notice-featureSnapshot"),
			).getByRole("button", { name: "Add context" }),
		).toBeInTheDocument();
		expect(
			within(screen.getByTestId("overview-notice-brief")).getByRole(
				"button",
				{
					name: "Edit the brief",
				},
			),
		).toBeInTheDocument();
		expect(
			screen.queryByTestId("overview-notice-goals"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("overview-notice-projectTypes"),
		).not.toBeInTheDocument();
	});

	it("shows a settings link only to someone who may change project settings", async () => {
		api.get.mockResolvedValue(withOutcomes(false));
		renderSection();

		const tech = await screen.findByTestId("overview-notice-techStack");
		expect(tech).toHaveTextContent("No repository is connected.");
		expect(
			within(tech).queryByRole("button", {
				name: "Open repository settings",
			}),
		).not.toBeInTheDocument();
	});
});
