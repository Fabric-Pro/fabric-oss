/**
 * The review panel of the stateful Overview (Fizzy #2188), rendered where it
 * lives: inside the shape section, against a mocked Overview read and decide
 * call. Each decision sends one call with the payload the reviewer chose, the
 * card shows what the server answered, and the Overview is reread after it.
 *
 * Copy resolves against the real `en.json`, so a missing key fails here.
 */

import { ORPCError } from "@orpc/client";
import type { OverviewRecommendationView } from "@repo/api/modules/projects/lib/overview/view-schema";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	render,
	renderHook,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
	makeWithheld,
	PROJECT_ID,
} from "./overview-fixtures";

expect.extend(axeMatchers);

const api = vi.hoisted(() => ({
	get: vi.fn(),
	decide: vi.fn(),
	toastError: vi.fn(),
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
			get: vi.fn(),
			overview: {
				get: api.get,
				getRefreshRun: vi.fn(),
				startRefresh: vi.fn(),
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
	ProjectSectionEditDialog: () => null,
}));

import { OverviewShapeSection } from "../OverviewShapeSection";
import { useOverviewDecisions } from "../useOverviewDecisions";

function renderPanel() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={queryClient}>
			{/* No documents: the block starts open, as today. */}
			<OverviewShapeSection
				project={makeProject()}
				projectId={PROJECT_ID}
			/>
		</QueryClientProvider>,
	);
}

/** The Overview read before a decision, then after it. */
function reads(before: ReturnType<typeof makeView>, after = before) {
	api.get.mockResolvedValueOnce(before).mockResolvedValue(after);
}

/** The server's answer to one decide call. */
function answer(...results: unknown[]) {
	api.decide.mockResolvedValueOnce({
		results,
		columnsWritten: [],
		briefWritten: false,
	});
}

function applied(
	recommendationId: string,
	overrides: Record<string, unknown> = {},
) {
	return {
		recommendationId,
		outcome: "APPLIED",
		section: "techStack",
		itemId: `item-${recommendationId}`,
		classification: "TO_BE",
		confirmedAsCurrent: false,
		edited: false,
		...overrides,
	};
}

async function card(name: string | RegExp) {
	return screen.findByRole("article", { name });
}

/**
 * The card once the server decided it. A decided card is rendered anew below
 * the undecided ones of its section, so it is looked up again by name.
 */
async function decidedCard(name: string, outcome: string) {
	return waitFor(() => {
		const element = screen.getByRole("article", { name });
		expect(element).toHaveAttribute("data-decided", "true");
		expect(within(element).getByText(outcome)).toBeVisible();
		return element;
	});
}

const lastDecisions = () =>
	api.decide.mock.calls.at(-1)?.[0] as {
		projectId: string;
		decisions: Array<Record<string, unknown>>;
	};

beforeEach(() => {
	vi.clearAllMocks();
	api.get.mockReset();
	api.decide.mockReset();
	window.localStorage.clear();
});

describe("OverviewReviewPanel — deciding (Fizzy #2188)", () => {
	it("sends one decide call for a plain accept and shows what the item landed as", async () => {
		const addition = makeRecommendation();
		reads(makeDeciderView({ undecided: [addition] }), makeDeciderView());
		answer(applied("rec-1"));
		renderPanel();

		const target = await card("PostgreSQL");
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept" }),
		);

		const decided = await decidedCard("PostgreSQL", "Applied as To Be.");
		expect(api.decide).toHaveBeenCalledTimes(1);
		expect(lastDecisions()).toEqual({
			projectId: PROJECT_ID,
			decisions: [{ recommendationId: "rec-1", decision: "accept" }],
		});
		// The Overview is reread after the call.
		expect(api.get).toHaveBeenCalledTimes(2);
		expect(
			within(decided).queryByRole("button", { name: "Accept" }),
		).not.toBeInTheDocument();
	});

	it("sends the edited label with an edit then accept, in one call", async () => {
		reads(makeDeciderView({ undecided: [makeRecommendation()] }));
		answer(applied("rec-1", { edited: true }));
		renderPanel();

		const target = await card("PostgreSQL");
		await userEvent.click(
			within(target).getByRole("button", { name: "Edit" }),
		);
		const field = within(target).getByLabelText("Text");
		await userEvent.clear(field);
		await userEvent.type(field, "PostgreSQL 16");
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept with edits" }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{
				recommendationId: "rec-1",
				decision: "accept",
				editedValue: { field: "text", value: "PostgreSQL 16" },
			},
		]);
	});

	it("edits every proposed label of a split update as labels", async () => {
		const split = makeRecommendation({
			id: "rec-split",
			section: "goals",
			kind: "UPDATE_ITEM",
			targetItemId: "item-goals-1",
			targetLabel: "Ship v1 and grow",
			proposedValue: {
				kind: "UPDATE_ITEM",
				items: [
					{ label: "Ship v1", classification: "TO_BE" },
					{ label: "Grow usage", classification: "TO_BE" },
				],
			},
		});
		reads(makeDeciderView({ undecided: [split] }));
		answer(applied("rec-split", { section: "goals", edited: true }));
		renderPanel();

		const target = await card("Change: Ship v1 and grow");
		await userEvent.click(
			within(target).getByRole("button", { name: "Edit" }),
		);
		const second = within(target).getByLabelText("Item 2");
		await userEvent.clear(second);
		await userEvent.type(second, "Grow weekly usage");
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept with edits" }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{
				recommendationId: "rec-split",
				decision: "accept",
				editedValue: {
					field: "labels",
					value: ["Ship v1", "Grow weekly usage"],
				},
			},
		]);
	});

	it("sends one reject call and says nothing changed", async () => {
		reads(makeDeciderView({ undecided: [makeRecommendation()] }));
		answer({
			recommendationId: "rec-1",
			outcome: "REJECTED",
			section: "techStack",
		});
		renderPanel();

		const target = await card("PostgreSQL");
		await userEvent.click(
			within(target).getByRole("button", { name: "Reject" }),
		);

		await decidedCard("PostgreSQL", "Rejected. Nothing was changed.");
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-1", decision: "reject" },
		]);
	});

	it("shows a new brief as the current text above the proposed one", async () => {
		const brief = makeRecommendation({
			id: "rec-brief",
			section: "brief",
			kind: "REPLACE_BRIEF",
			proposedValue: {
				kind: "REPLACE_BRIEF",
				text: "A synthetic brief for the example project and its API.",
			},
		});
		reads(makeDeciderView({ undecided: [brief] }));
		renderPanel();

		const target = await card("New brief");
		const current = within(target).getByText("Current brief");
		const proposed = within(target).getByText("Proposed brief");
		expect(
			current.compareDocumentPosition(proposed) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(target.querySelector("ins")).toHaveTextContent("and its API");
	});

	it("shows an applied brief as the proposal alone, not a diff against itself", async () => {
		const text = "A synthetic brief for the example project and its API.";
		const brief = makeRecommendation({
			id: "rec-brief",
			section: "brief",
			kind: "REPLACE_BRIEF",
			proposedValue: { kind: "REPLACE_BRIEF", text },
		});
		reads(
			makeDeciderView({ undecided: [brief] }),
			makeDeciderView({}, { brief: { text } }),
		);
		answer(
			applied("rec-brief", {
				section: "brief",
				itemId: null,
				classification: null,
			}),
		);
		renderPanel();

		await userEvent.click(
			within(await card("New brief")).getByRole("button", {
				name: "Accept",
			}),
		);

		const decided = await decidedCard(
			"New brief",
			"Applied: the brief was replaced.",
		);
		expect(
			within(decided).queryByText("Current brief"),
		).not.toBeInTheDocument();
		expect(within(decided).getByText(text)).toBeVisible();
	});

	it("says a resolved text flag updated the item, not what it is classified as", async () => {
		reads(
			makeDeciderView({
				undecided: [
					makeFlag({
						flagType: "STALE",
						conflictSubject: "TEXT",
						suggestedValue: "Valkey",
					}),
				],
			}),
		);
		answer(applied("flag-1", { classification: "AS_IS" }));
		renderPanel();

		await userEvent.click(
			within(await card("Check: Redis")).getByRole("button", {
				name: "Apply the suggestion",
			}),
		);

		await decidedCard("Check: Redis", "Applied: the item was updated.");
	});
});

describe("OverviewReviewPanel — As Is without a remaining source (Fizzy #2188)", () => {
	const unsupported = () =>
		makeRecommendation({
			id: "rec-asis",
			section: "featureSnapshot",
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Search", classification: "AS_IS" },
			},
			evidence: [{ kind: "CONTEXT_SOURCE", access: "unavailable" }],
		});

	it("says a plain accept stores To Be, and shows To Be as the result", async () => {
		reads(makeDeciderView({ undecided: [unsupported()] }));
		answer(
			applied("rec-asis", {
				section: "featureSnapshot",
				classification: "TO_BE",
			}),
		);
		renderPanel();

		const target = await card("Search");
		expect(
			within(target).getByText(
				"Accepting stores it as To Be: no source still supports As Is.",
			),
		).toBeVisible();
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept" }),
		);

		await decidedCard(
			"Search",
			"Applied as To Be: no source still supports As Is.",
		);
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-asis", decision: "accept" },
		]);
	});

	it("offers the To Be preview and Confirm as current for a Tech Stack As Is whose code source is gone", async () => {
		// The manifest analysis was deleted; an open context document does not
		// support As Is for the Tech Stack, which needs code.
		reads(
			makeDeciderView({
				undecided: [
					makeRecommendation({
						id: "rec-stack",
						section: "techStack",
						proposedValue: {
							kind: "ADD_ITEM",
							item: { label: "Next.js", classification: "AS_IS" },
						},
						evidence: [
							{ kind: "CODE_MANIFEST", access: "unavailable" },
							{
								kind: "CONTEXT_SOURCE",
								access: "open",
								sourceId: "ctx-arch",
								label: "Architecture notes",
								sourceUpdatedAt: "2026-11-19T09:00:00.000Z",
							},
						],
					}),
				],
			}),
		);
		renderPanel();

		const target = await card("Next.js");
		expect(
			within(target).getByText(
				"Accepting stores it as To Be: no source still supports As Is.",
			),
		).toBeVisible();
		expect(
			within(target).getByRole("button", { name: "Confirm as current" }),
		).toBeVisible();
	});

	it("sends the confirm-as-current marker from its own control", async () => {
		reads(makeDeciderView({ undecided: [unsupported()] }));
		answer(
			applied("rec-asis", {
				section: "featureSnapshot",
				classification: "AS_IS",
				confirmedAsCurrent: true,
			}),
		);
		renderPanel();

		const target = await card("Search");
		await userEvent.click(
			within(target).getByRole("button", { name: "Confirm as current" }),
		);

		await decidedCard("Search", "Applied as As Is, confirmed as current.");
		expect(lastDecisions().decisions).toEqual([
			{
				recommendationId: "rec-asis",
				decision: "accept",
				confirmAsCurrent: true,
			},
		]);
	});

	it("offers no confirmation while a source the reviewer cannot open may still support it", async () => {
		reads(
			makeDeciderView({
				undecided: [
					makeRecommendation({
						...unsupported(),
						evidence: [
							{ kind: "CONTEXT_SOURCE", access: "restricted" },
						],
					}),
				],
			}),
		);
		renderPanel();

		const target = await card("Search");
		expect(
			within(target).queryByRole("button", {
				name: "Confirm as current",
			}),
		).not.toBeInTheDocument();
	});
});

describe("OverviewReviewPanel — new text for an As Is item (Fizzy #2188)", () => {
	const NOTE =
		"No source still supports As Is, so applying it stores To Be unless you confirm it as current.";
	const viewWith = (classification: "AS_IS" | "TO_BE") =>
		makeDeciderView(
			{
				undecided: [
					makeFlag({
						flagType: "STALE",
						conflictSubject: "TEXT",
						suggestedValue: "Valkey",
					}),
				],
			},
			{
				sections: {
					goals: { items: [], recommendedAdditions: [] },
					featureSnapshot: { items: [], recommendedAdditions: [] },
					techStack: {
						items: [
							makeItem("techStack", "Redis", {
								classification,
								displayState: "STALE",
							}),
						],
						recommendedAdditions: [],
					},
					projectTypes: { items: [], recommendedAdditions: [] },
				},
			},
		);

	it("reads the flagged item's classification from the Overview and confirms the text as current", async () => {
		reads(viewWith("AS_IS"));
		answer(
			applied("flag-1", {
				classification: "AS_IS",
				confirmedAsCurrent: true,
			}),
		);
		renderPanel();

		const target = await card(/Redis/);
		expect(within(target).getByText(NOTE)).toBeVisible();
		await userEvent.click(
			within(target).getByRole("button", { name: "Confirm as current" }),
		);

		await waitFor(() =>
			expect(lastDecisions().decisions).toEqual([
				{
					recommendationId: "flag-1",
					decision: "accept",
					confirmAsCurrent: true,
				},
			]),
		);
		// The card and the live announcement both say it.
		expect(
			await screen.findAllByText(
				"Applied as As Is, confirmed as current.",
			),
		).toHaveLength(2);
	});

	it("says the new text landed as To Be when the reviewer applies it without confirming", async () => {
		reads(viewWith("AS_IS"));
		answer(applied("flag-1", { classification: "TO_BE" }));
		renderPanel();

		const target = await card(/Redis/);
		await userEvent.click(
			within(target).getByRole("button", {
				name: "Apply the suggestion",
			}),
		);

		expect(
			await screen.findAllByText(
				"Applied as To Be: no source still supports As Is.",
			),
		).toHaveLength(2);
	});

	it("offers no confirmation when the flagged item is To Be", async () => {
		reads(viewWith("TO_BE"));
		renderPanel();

		const target = await card(/Redis/);
		expect(within(target).queryByText(NOTE)).not.toBeInTheDocument();
		expect(
			within(target).queryByRole("button", {
				name: "Confirm as current",
			}),
		).not.toBeInTheDocument();
	});
});

describe("OverviewReviewPanel — nothing to review (Fizzy #2188)", () => {
	it("reads Up to date after a refresh that proposed nothing", async () => {
		reads(makeDeciderView());
		renderPanel();

		expect(
			await screen.findByTestId("overview-review-empty"),
		).toHaveTextContent("Up to date, nothing to recommend");
	});

	it("shows no panel line before the first refresh", async () => {
		reads(makeView());
		renderPanel();

		await screen.findByText("Not refreshed yet");
		expect(
			screen.queryByTestId("overview-review-empty"),
		).not.toBeInTheDocument();
	});

	it("reads All decided after the last decision", async () => {
		reads(
			makeDeciderView({ undecided: [makeRecommendation()] }),
			makeDeciderView(),
		);
		answer(applied("rec-1"));
		renderPanel();

		const target = await card("PostgreSQL");
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept" }),
		);

		expect(
			await screen.findByTestId("overview-review-empty"),
		).toHaveTextContent("All decided");
	});
});

describe("OverviewReviewPanel — superseded and outdated (Fizzy #2188)", () => {
	it("lists a superseded recommendation in a collapsed group with its reason and no action", async () => {
		reads(
			makeDeciderView({
				superseded: [
					makeRecommendation({
						id: "rec-old",
						status: "SUPERSEDED",
						statusReason: "SUPERSEDED_BY_NEW_VERDICT",
						proposedValue: {
							kind: "ADD_ITEM",
							item: { label: "MySQL", classification: "TO_BE" },
						},
					}),
				],
			}),
		);
		renderPanel();

		const disclosure = await screen.findByRole("button", {
			name: "1 superseded or outdated recommendation",
		});
		expect(disclosure).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("Tech Stack: MySQL")).not.toBeInTheDocument();

		await userEvent.click(disclosure);

		const group = screen.getByTestId("overview-review-closed");
		expect(within(group).getByText("Tech Stack: MySQL")).toBeVisible();
		expect(
			within(group).getByText(
				"Superseded: a later refresh reached a different conclusion about this item.",
			),
		).toBeVisible();
		expect(within(group).queryByRole("button")).not.toBeInTheDocument();
		expect(within(group).queryByRole("checkbox")).not.toBeInTheDocument();
	});
});

describe("OverviewReviewPanel — withheld recommendations (Fizzy #2188)", () => {
	const WITHHELD =
		"The details of this recommendation come from a source you can't open, so they are hidden from you.";

	it("shows a withheld addition by kind with its restricted source, and offers only Reject", async () => {
		reads(makeDeciderView({ undecided: [makeWithheld()] }));
		answer({
			recommendationId: "rec-withheld",
			outcome: "REJECTED",
			section: "techStack",
		});
		renderPanel();

		const target = await card("A recommended addition");
		expect(within(target).getByText("Details withheld")).toBeVisible();
		expect(within(target).getByText(WITHHELD)).toBeVisible();
		expect(within(target).getByText("Meeting transcript")).toHaveAttribute(
			"data-evidence-access",
			"restricted",
		);
		expect(
			within(target).queryByText(/no longer exists/),
		).not.toBeInTheDocument();
		expect(
			within(target).queryByText(/Proposed as/),
		).not.toBeInTheDocument();
		expect(within(target).queryByRole("checkbox")).not.toBeInTheDocument();
		for (const name of ["Accept", "Edit", "Confirm as current"]) {
			expect(
				within(target).queryByRole("button", { name }),
			).not.toBeInTheDocument();
		}
		// With nothing else selectable, there is no bulk accept at all.
		expect(
			screen.queryByRole("checkbox", { name: "Select all" }),
		).not.toBeInTheDocument();

		await userEvent.click(
			within(target).getByRole("button", { name: "Reject" }),
		);
		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-withheld", decision: "reject" },
		]);
		// Once decided, the card keeps its withheld state with the outcome.
		const decided = await decidedCard(
			"A recommended addition",
			"Rejected. Nothing was changed.",
		);
		expect(within(decided).getByText("Details withheld")).toBeVisible();
		expect(within(decided).getByText(WITHHELD)).toBeVisible();
		expect(
			within(decided).queryByText(/no longer exists/),
		).not.toBeInTheDocument();
	});

	it("names the item of a withheld change while it stands, and offers no Accept, Edit or Remove", async () => {
		reads(
			makeDeciderView({
				undecided: [
					makeWithheld({
						kind: "UPDATE_ITEM",
						targetItemId: "item-techStack-Redis",
						targetLabel: "Redis",
						baseRevision: 1,
					}),
				],
			}),
		);
		renderPanel();

		const target = await card("A recommended change to Redis");
		expect(within(target).getByText(WITHHELD)).toBeVisible();
		for (const name of ["Accept", "Edit", "Remove"]) {
			expect(
				within(target).queryByRole("button", { name }),
			).not.toBeInTheDocument();
		}
		expect(
			within(target).getByRole("button", { name: "Reject" }),
		).toBeVisible();
	});

	it("titles a withheld change whose item is gone by its kind alone", async () => {
		reads(
			makeDeciderView({
				undecided: [
					makeWithheld({
						kind: "UPDATE_ITEM",
						targetItemId: "item-gone",
					}),
				],
			}),
		);
		renderPanel();

		const target = await card("A recommended change");
		expect(
			within(target).queryByText(/no longer exists/),
		).not.toBeInTheDocument();
	});

	it("shows a withheld new brief without a diff", async () => {
		reads(
			makeDeciderView({
				undecided: [
					makeWithheld({ section: "brief", kind: "REPLACE_BRIEF" }),
				],
			}),
		);
		renderPanel();

		const target = await card("A new brief");
		expect(within(target).getByText(WITHHELD)).toBeVisible();
		expect(
			within(target).queryByText("Proposed brief"),
		).not.toBeInTheDocument();
		expect(
			within(target).queryByRole("button", { name: "Accept" }),
		).not.toBeInTheDocument();
	});

	it("offers only Keep on a withheld flag, with no guessed state", async () => {
		reads(
			makeDeciderView({
				undecided: [
					makeWithheld({
						kind: "FLAG_ITEM",
						targetItemId: "item-techStack-Redis",
						targetLabel: "Redis",
						baseRevision: 1,
					}),
				],
			}),
		);
		answer({
			recommendationId: "rec-withheld",
			outcome: "KEPT",
			section: "techStack",
		});
		renderPanel();

		const target = await card("A check on Redis");
		expect(within(target).getByText(WITHHELD)).toBeVisible();
		expect(within(target).getByText("Details withheld")).toBeVisible();
		expect(
			within(target).queryByText("Stale / Needs Review"),
		).not.toBeInTheDocument();
		for (const name of ["Accept", "Apply suggestion", "Edit", "Remove"]) {
			expect(
				within(target).queryByRole("button", { name }),
			).not.toBeInTheDocument();
		}

		await userEvent.click(
			within(target).getByRole("button", { name: "Keep as it is" }),
		);
		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-withheld", decision: "keep" },
		]);
	});

	it("leaves a withheld card out of Select all and Accept selected", async () => {
		reads(
			makeDeciderView({
				undecided: [
					makeRecommendation({ id: "rec-a" }),
					makeWithheld(),
				],
			}),
		);
		answer(applied("rec-a"));
		renderPanel();

		await card("A recommended addition");
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Select all" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Accept selected (1)" }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-a", decision: "accept" },
		]);
	});

	it("shows a withheld superseded recommendation by kind, with why its details are hidden", async () => {
		reads(
			makeDeciderView({
				superseded: [makeWithheld({ status: "SUPERSEDED" })],
			}),
		);
		renderPanel();

		await userEvent.click(
			await screen.findByRole("button", {
				name: "1 superseded or outdated recommendation",
			}),
		);

		const group = screen.getByTestId("overview-review-closed");
		expect(
			within(group).getByText("Tech Stack: A recommended addition"),
		).toBeVisible();
		expect(within(group).getByText(WITHHELD)).toBeVisible();
		expect(
			within(group).getByText("Superseded: a later refresh replaced it."),
		).toBeVisible();
		expect(
			within(group).queryByText(/no longer exists/),
		).not.toBeInTheDocument();
	});
});

describe("OverviewReviewPanel — access (Fizzy #2188)", () => {
	it("shows a Viewer the count and no card", async () => {
		reads(
			makeView({
				canDecide: false,
				lastCompletedRun: COMPLETED_RUN,
				undecidedCount: 2,
				refreshMode: {
					mode: "DO_BOTH",
					isDefault: true,
					canChange: false,
				},
				recommendations: { access: "count_only" },
			}),
		);
		renderPanel();

		expect(
			await screen.findByText(
				"2 recommendations pending review by a project editor.",
			),
		).toBeVisible();
		expect(screen.queryByRole("article")).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Accept" }),
		).not.toBeInTheDocument();
	});
});

describe("OverviewReviewPanel — Accept selected (Fizzy #2188)", () => {
	it("sends the selected additions and never a flag's id", async () => {
		const first = makeRecommendation({ id: "rec-a" });
		const second = makeRecommendation({
			id: "rec-b",
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Kafka", classification: "TO_BE" },
			},
		});
		const flag = makeFlag({
			flagType: "STALE",
			conflictSubject: "TEXT",
			suggestedValue: "Valkey",
		});
		reads(makeDeciderView({ undecided: [first, flag, second] }));
		answer(applied("rec-a"), applied("rec-b"));
		renderPanel();

		await card("PostgreSQL");
		expect(
			within(await card("Check: Redis")).queryByRole("checkbox"),
		).not.toBeInTheDocument();
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Select all" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Accept selected (2)" }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-a", decision: "accept" },
			{ recommendationId: "rec-b", decision: "accept" },
		]);
	});

	it("leaves out a selected card once its edit is opened", async () => {
		const second = makeRecommendation({
			id: "rec-b",
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Kafka", classification: "TO_BE" },
			},
		});
		reads(makeDeciderView({ undecided: [makeRecommendation(), second] }));
		answer(applied("rec-b"));
		renderPanel();

		await card("PostgreSQL");
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Select all" }),
		);
		await userEvent.click(
			within(await card("PostgreSQL")).getByRole("button", {
				name: "Edit",
			}),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Accept selected (1)" }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-b", decision: "accept" },
		]);
		// The draft is still open on the card that was being edited.
		expect(
			within(await card("PostgreSQL")).getByLabelText("Text"),
		).toBeInTheDocument();
	});

	it("keeps a card whose Edit is open out of Select all, and its draft open, Fizzy #2188", async () => {
		const second = makeRecommendation({
			id: "rec-b",
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Kafka", classification: "TO_BE" },
			},
		});
		reads(makeDeciderView({ undecided: [makeRecommendation(), second] }));
		answer(applied("rec-b"));
		renderPanel();

		const editing = await card("PostgreSQL");
		await userEvent.click(
			within(editing).getByRole("button", { name: "Edit" }),
		);
		const field = within(editing).getByLabelText("Text");
		await userEvent.clear(field);
		await userEvent.type(field, "PostgreSQL 16");
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Select all" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: /Accept selected/ }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1));
		expect(lastDecisions().decisions).toEqual([
			{ recommendationId: "rec-b", decision: "accept" },
		]);
		await decidedCard("Kafka", "Applied as To Be.");
		expect(
			within(await card("PostgreSQL")).getByLabelText("Text"),
		).toHaveValue("PostgreSQL 16");
	});

	it("announces a bulk accept whose later call failed as partial, Fizzy #2188", async () => {
		const many = Array.from({ length: 51 }, (_, index) =>
			makeRecommendation({
				id: `rec-${index}`,
				proposedValue: {
					kind: "ADD_ITEM",
					item: { label: `Tool ${index}`, classification: "TO_BE" },
				},
			}),
		);
		reads(makeDeciderView({ undecided: many }));
		api.decide
			.mockImplementationOnce(
				async ({
					decisions,
				}: {
					decisions: Array<{ recommendationId: string }>;
				}) => ({
					results: decisions.map((entry) =>
						applied(entry.recommendationId),
					),
					columnsWritten: ["techStack"],
					briefWritten: false,
				}),
			)
			.mockRejectedValueOnce(
				new ORPCError("CONFLICT", {
					data: { code: "OVERVIEW_BUSY", retryable: true },
				}),
			);
		renderPanel();

		await card("Tool 0");
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Select all" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Accept selected (51)" }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(2));
		await waitFor(() =>
			expect(
				screen.getByText(
					"50 recommendations decided; the rest could not be decided.",
				),
			).toBeInTheDocument(),
		);
	});

	it("splits more than 50 selected ids into calls of at most 50", async () => {
		const many = Array.from({ length: 51 }, (_, index) =>
			makeRecommendation({
				id: `rec-${index}`,
				proposedValue: {
					kind: "ADD_ITEM",
					item: { label: `Tool ${index}`, classification: "TO_BE" },
				},
			}),
		);
		reads(makeDeciderView({ undecided: many }));
		api.decide.mockImplementation(
			async ({
				decisions,
			}: {
				decisions: Array<{ recommendationId: string }>;
			}) => ({
				results: decisions.map((entry) =>
					applied(entry.recommendationId),
				),
				columnsWritten: ["techStack"],
				briefWritten: false,
			}),
		);
		renderPanel();

		await card("Tool 0");
		await userEvent.click(
			screen.getByRole("checkbox", { name: "Select all" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Accept selected (51)" }),
		);

		await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(2));
		expect(api.decide.mock.calls[0]?.[0].decisions).toHaveLength(50);
		expect(api.decide.mock.calls[1]?.[0].decisions).toHaveLength(1);
	});
});

describe("OverviewReviewPanel — outcomes from the server (Fizzy #2188)", () => {
	it("shows an outdated result's reason and takes the card's actions away", async () => {
		reads(makeDeciderView({ undecided: [makeRecommendation()] }));
		answer({
			recommendationId: "rec-1",
			outcome: "OUTDATED",
			statusReason: "ITEM_ALREADY_EXISTS",
		});
		renderPanel();

		const target = await card("PostgreSQL");
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept" }),
		);

		const decided = await decidedCard(
			"PostgreSQL",
			"Outdated: an item with this text already exists.",
		);
		expect(within(decided).queryByRole("button")).not.toBeInTheDocument();
		expect(within(decided).queryByRole("checkbox")).not.toBeInTheDocument();
	});

	it("names who decided first, and a deleted account when they are gone", async () => {
		const other = makeRecommendation({
			id: "rec-2",
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Kafka", classification: "TO_BE" },
			},
		});
		reads(makeDeciderView({ undecided: [makeRecommendation(), other] }));
		answer({
			recommendationId: "rec-1",
			outcome: "ALREADY_DECIDED",
			decision: "ACCEPT",
			decidedAt: new Date("2026-12-02T09:00:00.000Z"),
			decidedBy: { id: "user-2", name: "Example Reviewer" },
		});
		answer({
			recommendationId: "rec-2",
			outcome: "ALREADY_DECIDED",
			decision: "REJECT",
			decidedAt: null,
			decidedBy: null,
		});
		renderPanel();

		const first = await card("PostgreSQL");
		await userEvent.click(
			within(first).getByRole("button", { name: "Accept" }),
		);
		await decidedCard("PostgreSQL", "Already decided by Example Reviewer.");
		expect(api.toastError).not.toHaveBeenCalled();

		const second = await card("Kafka");
		await userEvent.click(
			within(second).getByRole("button", { name: "Reject" }),
		);
		await decidedCard("Kafka", "Already decided by a deleted account.");
	});

	it("keeps no edit ahead of the server when the accept is refused", async () => {
		reads(makeDeciderView({ undecided: [makeRecommendation()] }));
		answer({
			recommendationId: "rec-1",
			outcome: "INVALID",
			reason: "label_too_long",
		});
		renderPanel();

		const target = await card("PostgreSQL");
		await userEvent.click(
			within(target).getByRole("button", { name: "Edit" }),
		);
		const field = within(target).getByLabelText("Text");
		await userEvent.clear(field);
		await userEvent.type(field, "A label far too long for the section");
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept with edits" }),
		);

		await waitFor(() =>
			expect(
				within(target).getByText("Not applied: the text is too long."),
			).toBeVisible(),
		);
		// The card shows the server's value and its actions again.
		expect(within(target).queryByRole("textbox")).not.toBeInTheDocument();
		expect(
			within(target).queryByText("A label far too long for the section"),
		).not.toBeInTheDocument();
		expect(target).toHaveAttribute("data-decided", "false");
		expect(
			within(target).getByRole("button", { name: "Accept" }),
		).toBeEnabled();
		// Not a decision: the panel does not read "All decided".
		expect(
			screen.queryByTestId("overview-review-empty"),
		).not.toBeInTheDocument();
	});

	it("leaves the card as it was and says why when the call itself is refused", async () => {
		reads(makeDeciderView({ undecided: [makeRecommendation()] }));
		api.decide.mockRejectedValueOnce(
			new ORPCError("CONFLICT", {
				message: "busy",
				data: { code: "OVERVIEW_BUSY", retryable: true },
			}),
		);
		renderPanel();

		const target = await card("PostgreSQL");
		await userEvent.click(
			within(target).getByRole("button", { name: "Accept" }),
		);

		await waitFor(() =>
			expect(api.toastError).toHaveBeenCalledWith(
				"Someone else is changing this Overview. Try again in a moment.",
			),
		);
		expect(target).toHaveAttribute("data-decided", "false");
		expect(
			within(target).getByRole("button", { name: "Accept" }),
		).toBeEnabled();
		// Reread anyway: the call may have raced another change.
		expect(api.get).toHaveBeenCalledTimes(2);
	});
});

describe("OverviewReviewPanel — evidence (Fizzy #2188)", () => {
	it("links a source the reviewer may open, and shows only the category of one they may not", async () => {
		const evidence: OverviewRecommendationView["evidence"] = [
			{
				kind: "CONTEXT_SOURCE",
				access: "open",
				sourceId: "ctx-1",
				label: "Example requirements",
				sourceUpdatedAt: "2026-11-30T10:00:00.000Z",
				contextType: "LINK",
			},
			{ kind: "TRANSCRIPT", access: "restricted" },
			{ kind: "GENERATED_DOCUMENT", access: "unavailable" },
			{
				kind: "CODE_FILE",
				access: "open",
				sourceId: "code-1",
				label: "src/db.ts",
				sourceUpdatedAt: "2026-11-30T10:00:00.000Z",
			},
		];
		reads(
			makeDeciderView({ undecided: [makeRecommendation({ evidence })] }),
		);
		renderPanel();

		const target = await card("PostgreSQL");
		expect(
			within(target).getByRole("link", {
				name: "Context document: Example requirements",
			}),
		).toHaveAttribute(
			"href",
			`/app/example-org/projects/${PROJECT_ID}/contexts/ctx-1`,
		);
		const restricted = within(target).getByText("Meeting transcript");
		expect(restricted.closest("a")).toBeNull();
		expect(restricted).toHaveAttribute(
			"data-evidence-access",
			"restricted",
		);
		expect(
			within(target).getByText("Source no longer available"),
		).toBeVisible();
		// Code has no page in the app: its path, no link.
		expect(
			within(target).getByText("Code file: src/db.ts").closest("a"),
		).toBeNull();
		expect(within(target).getAllByRole("link")).toHaveLength(1);
	});

	it("links a context only when the app has a page for its type, Fizzy #2188", async () => {
		const open = (
			kind: "CONTEXT_SOURCE" | "TRANSCRIPT",
			sourceId: string,
			label: string,
			contextType: string,
		) => ({
			kind,
			access: "open" as const,
			sourceId,
			label,
			sourceUpdatedAt: "2026-11-30T10:00:00.000Z",
			contextType,
		});
		reads(
			makeDeciderView({
				undecided: [
					makeRecommendation({
						evidence: [
							open(
								"TRANSCRIPT",
								"ctx-meeting",
								"Kickoff",
								"MEETING_TRANSCRIPT",
							),
							open(
								"CONTEXT_SOURCE",
								"ctx-file",
								"Spec.pdf",
								"FILE",
							),
							open(
								"TRANSCRIPT",
								"ctx-huddle",
								"Huddle",
								"SLACK_HUDDLE_NOTES",
							),
						],
					}),
				],
			}),
		);
		renderPanel();

		const target = await card("PostgreSQL");
		expect(
			within(target).getByRole("link", { name: /Kickoff/ }),
		).toHaveAttribute(
			"href",
			`/app/example-org/projects/${PROJECT_ID}/contexts/ctx-meeting`,
		);
		// No page shows an uploaded file or huddle notes: the name, no link.
		expect(
			within(target)
				.getByText(/Spec\.pdf/)
				.closest("a"),
		).toBeNull();
		expect(
			within(target)
				.getByText(/Huddle/)
				.closest("a"),
		).toBeNull();
		expect(within(target).getAllByRole("link")).toHaveLength(1);
	});
});

describe("OverviewReviewPanel — focus and accessibility (Fizzy #2188)", () => {
	it("moves focus to the next card after a decision, then to the heading", async () => {
		const second = makeRecommendation({
			id: "rec-2",
			proposedValue: {
				kind: "ADD_ITEM",
				item: { label: "Kafka", classification: "TO_BE" },
			},
		});
		reads(makeDeciderView({ undecided: [makeRecommendation(), second] }));
		answer(applied("rec-1"));
		answer(applied("rec-2"));
		renderPanel();

		const first = await card("PostgreSQL");
		await userEvent.click(
			within(first).getByRole("button", { name: "Accept" }),
		);
		await waitFor(() =>
			expect(document.activeElement).toBe(
				screen.getByRole("article", { name: "Kafka" }),
			),
		);

		await userEvent.click(
			within(screen.getByRole("article", { name: "Kafka" })).getByRole(
				"button",
				{ name: "Accept" },
			),
		);
		await waitFor(() =>
			expect(document.activeElement).toBe(
				screen.getByRole("heading", {
					name: "Recommendations to review",
				}),
			),
		);
	});

	it("has no axe violations with every kind of card", async () => {
		const { container } = (() => {
			reads(
				makeDeciderView({
					undecided: [
						makeRecommendation({
							evidence: [
								{ kind: "CODE_FILE", access: "restricted" },
							],
						}),
						makeRecommendation({
							id: "rec-brief",
							section: "brief",
							kind: "REPLACE_BRIEF",
							proposedValue: {
								kind: "REPLACE_BRIEF",
								text: "A new synthetic brief.",
							},
						}),
						makeFlag({
							flagType: "CONFLICTING",
							conflictSubject: "CLASSIFICATION",
							suggestedValue: "TO_BE",
						}),
						makeWithheld(),
					],
					outdated: [
						makeRecommendation({
							id: "rec-out",
							status: "OUTDATED",
							statusReason: "ITEM_CHANGED",
						}),
					],
				}),
			);
			return renderPanel();
		})();
		await card("PostgreSQL");

		expect(await axe(container)).toHaveNoViolations();
	});
});

describe("useOverviewDecisions — a refresh completing mid-call (Fizzy #2188)", () => {
	it("records no outcome of a decide call that a newly completed refresh overtook", async () => {
		let release!: (value: unknown) => void;
		api.decide.mockReturnValueOnce(
			new Promise((resolve) => {
				release = resolve;
			}),
		);
		const invalidate = vi.fn();
		const { result, rerender } = renderHook(
			({ lastRunId }: { lastRunId: string }) =>
				useOverviewDecisions({
					projectId: PROJECT_ID,
					lastRunId,
					invalidate,
				}),
			{ initialProps: { lastRunId: "run-1" } },
		);

		let call!: Promise<unknown>;
		act(() => {
			call = result.current.decide([
				{
					recommendation: makeRecommendation(),
					input: { decision: "accept" },
				},
			]);
		});
		rerender({ lastRunId: "run-2" });
		await act(async () => {
			release({
				results: [applied("rec-1")],
				columnsWritten: [],
				briefWritten: false,
			});
			await call;
		});

		// The call ran to its end (it rereads), yet the new review is clean.
		expect(invalidate).toHaveBeenCalledTimes(1);
		expect(result.current.settled.size).toBe(0);
		expect(result.current.decidedInSession).toBe(false);
	});
});
