import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	buildGenerationTabModel,
	GenerationTabPanels,
	GenerationTabTriggers,
} from "@saas/projects/components/publishing-suite/GenerationTabs";
import type { PlanningAnalysisDocument } from "@saas/projects/components/publishing-suite/planning-analysis-content";
import {
	ALL_POST_TYPES,
	GENERATION_ACTIVE_POST_TYPES,
} from "@saas/projects/components/publishing-suite/topic-shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tabs, TabsList } from "@ui/components/tabs";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

// FR6(b). The tab must DELEGATE its label, not compute one. A spy rather than a
// source scrape: a scrape is fooled by a doc comment mentioning the identifier,
// and worse, by one keeping the guard green after the real call is deleted.
vi.mock("@repo/utils/publishing-restrictions", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@repo/utils/publishing-restrictions")
		>();
	return { ...actual, decisionLabel: vi.fn(actual.decisionLabel) };
});

/**
 * The generation tab strip (Fizzy #1853, Phase 2B-1).
 *
 * Assertions are on the ACCESSIBLE NAME of each trigger, never on a class. FR5
 * requires state not to rely on colour alone, and a test that asserted
 * `class="text-primary"` would pass on a build where the badge TEXT had been
 * dropped — which is precisely the regression FR5 exists to prevent.
 */

function analysisWith(
	buckets: Partial<
		Record<
			"recommended" | "needsConfirmation" | "deferred",
			{ type: string; rationale: string }[]
		>
	>,
): PlanningAnalysisDocument {
	const filled = (
		["recommended", "needsConfirmation", "deferred"] as const
	).flatMap((key) => {
		const items = buckets[key] ?? [];
		return items.length > 0 ? [{ key, label: key, items }] : [];
	});
	return {
		prose: [],
		keyDetails: [],
		buckets:
			filled.length > 0
				? [
						{
							key: "contentTypes",
							label: "Content types",
							buckets: filled,
						},
					]
				: [],
		sourceSignals: [],
		risks: [],
		questions: [],
		preDraftGuidance: null,
	};
}

function thread(over: Record<string, unknown> = {}) {
	return {
		root: {
			id: "thread-1",
			parentId: null,
			kind: "QUESTION",
			status: "OPEN",
			authorType: "AGENT",
			authorUserId: null,
			questionId: "q1",
			decisionKind: "CUSTOMER_NAME",
			subject: "the customer name",
			summary: null,
			content: "May we name the customer?",
			recommendedResponse: null,
			whyItMatters: null,
			answerSource: null,
			analysisVersion: 1,
			createdAt: new Date(),
			...over,
		},
		replies: [],
	} as never;
}

/**
 * A QueryClientProvider is required from Phase 2B-2 onward: the Short Post tab's
 * panel owns its own generate and select mutations, so the strip is no longer a
 * purely presentational component. Retries off and a fresh client per render, so
 * one test's cache cannot answer another's question.
 */
/**
 * Mount the generation tabs the way the Topic Item Page now does.
 *
 * The 2A rework split `GenerationTabs` into a model, row 2 of the page's tab
 * strip, and the panels — so the harness composes them exactly as the page
 * does rather than rendering one component. Every assertion below is unchanged;
 * only the mounting moved.
 *
 * `hasError`'s banner is the page's, not this component's, so it is asserted in
 * `publishing-topic-item-page.test.tsx`. What is asserted here is the part this
 * module still owns: a failed read must not let a type claim GENERATED.
 */
function ControlledTabs({
	children,
}: {
	children: (activeTab: string) => React.ReactNode;
}) {
	const [activeTab, setActiveTab] = useState("TWEET");
	return (
		<Tabs value={activeTab} onValueChange={setActiveTab}>
			{children(activeTab)}
		</Tabs>
	);
}

function renderTabs(
	over: Partial<
		Parameters<typeof buildGenerationTabModel>[0] &
			Parameters<typeof GenerationTabPanels>[0]
	> = {},
) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	const input = {
		analysis: null,
		drafts: [],
		workingDrafts: [],
		decisionThreads: [],
		hasError: false,
		...over,
	} as Parameters<typeof buildGenerationTabModel>[0];
	const model = buildGenerationTabModel(input);
	return render(
		<QueryClientProvider client={client}>
			<ControlledTabs>
				{(activeTab) => (
					<>
						<TabsList aria-label="Content generation">
							<GenerationTabTriggers
								model={model}
								postTypes={ALL_POST_TYPES}
							/>
						</TabsList>
						<GenerationTabPanels
							activeTab={activeTab}
							model={model}
							postTypes={ALL_POST_TYPES}
							projectId="p1"
							organizationId="org1"
							topicId="t1"
							canEdit={true}
							analysis={input.analysis}
							drafts={input.drafts}
							workingDrafts={input.workingDrafts}
							decisionThreads={input.decisionThreads}
							isLoading={false}
							{...over}
						/>
					</>
				)}
			</ControlledTabs>
		</QueryClientProvider>,
	);
}

const tablist = () =>
	screen.getByRole("tablist", { name: /content generation/i });

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../../../..");
const generationTabsSource = readFileSync(
	path.resolve(
		repoRoot,
		"apps/web/modules/saas/projects/components/publishing-suite/GenerationTabs.tsx",
	),
	"utf8",
);

describe("GenerationTabs — the pairing rule (Fizzy #1988, Phase 2D-1)", () => {
	// `GENERATION_ACTIVE_POST_TYPES` makes a tab selectable AND makes
	// `GenerationTabPanels` mount a `TabsContent` for it, so an entry there
	// without a matching `postType === "…"` arm in `GenerationPanel`'s chain
	// renders a selectable tab whose body carries nothing type-specific.
	// `topic-shared.ts`'s own docblock calls this "a rule for a person to
	// keep, not one a test can check for you" — this is that check.
	//
	// It reads the SOURCE rather than mounting every panel and asserting on
	// `container`: `GenerationPanel` always renders its "Recommendation"
	// section regardless of which arm fires (or whether one fires at all), so
	// a rendered-DOM assertion stays green with or without the arm and would
	// not have caught this. Measured directly: adding `WEBINAR_SCRIPT` to
	// `GENERATION_ACTIVE_POST_TYPES` without its arm still left
	// `container` non-empty. The AST form is the one that actually binds.
	it("gives every active post type a matching arm in GenerationPanel's postType chain", () => {
		for (const postType of GENERATION_ACTIVE_POST_TYPES) {
			expect(generationTabsSource).toContain(
				`postType === "${postType}"`,
			);
		}
	});
});

describe("GenerationTabs — which tabs are live", () => {
	it("enables the two Phase 2B content types", () => {
		renderTabs();

		expect(
			within(tablist()).getByRole("tab", {
				name: /short post \/ tweet/i,
			}),
		).toBeEnabled();
		expect(
			within(tablist()).getByRole("tab", { name: /blog post/i }),
		).toBeEnabled();
	});

	it("activates BOTH 2C types, leaving no tab Coming Soon", () => {
		// Inverted twice, and the history is the assertion. 2A asserted all four
		// tabs were disabled and read "Coming soon"; 2B activated two; 2C-1
		// (#1854) activated Case Study and this case became "Case Study is live,
		// Stakeholder Email is not"; 2C-2 activates the last one. What would be
		// a regression now is either 2C tab being disabled — and a "Coming soon"
		// badge where a real state badge belongs, which is the half a mere
		// `toBeEnabled()` would not catch.
		renderTabs();

		for (const name of [/case study/i, /stakeholder email/i]) {
			const tab = within(tablist()).getByRole("tab", { name });
			expect(tab).toBeEnabled();
			expect(tab).toHaveAccessibleName(/available/i);
			expect(tab).not.toHaveAccessibleName(/coming soon/i);
		}
	});

	it("leaves NO tab reading Coming Soon at all", () => {
		// The whole-strip form of the case above. Asserting the two 2C tabs
		// individually would still pass on a build that regressed one of the 2B
		// ones back to a placeholder, and "every content type is live" is the
		// claim 2C-2 actually makes.
		renderTabs();

		expect(
			within(tablist()).queryByRole("tab", { name: /coming soon/i }),
		).not.toBeInTheDocument();
	});

	it("uses the card's name for the short-post tab without renaming the Inbox chip", () => {
		// One list with two label fields, not two lists. The Inbox chip keeps
		// the short "Tweet"; only the generation tab reads the longer name.
		renderTabs();

		expect(
			within(tablist()).getByRole("tab", {
				name: /short post \/ tweet/i,
			}),
		).toBeInTheDocument();
	});
});

describe("GenerationTabs — state is in the accessible name (FR5)", () => {
	it("announces Recommended for a type the analysis recommends", () => {
		renderTabs({
			analysis: analysisWith({
				recommended: [{ type: "Blog Post", rationale: "worth it" }],
			}),
		});

		expect(
			within(tablist()).getByRole("tab", {
				name: /blog post.*recommended/i,
			}),
		).toBeInTheDocument();
	});

	it("shows an accessible recommendation star before a walkthrough is generated", () => {
		renderTabs({
			analysis: analysisWith({
				recommended: [
					{
						type: "Video Walkthrough Script",
						rationale:
							"The documented flow can be shown step by step.",
					},
				],
			}),
		});

		const tab = within(tablist()).getByRole("tab", {
			name: /^video walkthrough script recommended$/i,
		});
		expect(tab.querySelector("svg.lucide-star")).toBeVisible();
	});

	it("announces Generated for a type with a READY draft", () => {
		renderTabs({
			drafts: [
				{
					postType: "TWEET",
					latestAttempt: null,
					latestReady: {
						id: "d1",
						postType: "TWEET",
						version: 1,
						status: "READY",
						error: null,
						createdAt: new Date(),
						updatedAt: new Date(),
					},
				},
			],
		});

		expect(
			within(tablist()).getByRole("tab", {
				name: /short post \/ tweet.*generated/i,
			}),
		).toBeInTheDocument();
	});

	it("keeps the walkthrough Generated indicator visible with a blocker", () => {
		renderTabs({
			decisionThreads: [
				thread({
					kind: "BLOCKER",
					decisionKind: "MISSING_ASSET",
					subject: "Dashboard screenshot",
				}),
			],
			drafts: [
				{
					postType: "VIDEO_WALKTHROUGH_SCRIPT",
					latestAttempt: null,
					latestReady: {
						id: "d1",
						postType: "VIDEO_WALKTHROUGH_SCRIPT",
						version: 1,
						status: "READY",
						error: null,
						createdAt: new Date(),
						updatedAt: new Date(),
					},
					versions: [],
				},
			],
		});
		const tab = within(tablist()).getByRole("tab", {
			name: /video walkthrough script.*generated.*needs confirmation/i,
		});
		expect(
			tab.querySelector(
				"svg.lucide-circle-check, svg.lucide-circle-check-big",
			),
		).toBeVisible();
	});

	it("does not repeat topic-wide questions on content tabs", () => {
		// The strip used to stack a state chip, a caution chip and a changed
		// chip -- four 10px uppercase pills on one row, louder than the tabs
		// they annotated. One mark now, and where there is a count it IS the
		// mark: the number is the actionable half. The words stay in the
		// accessible name, so nothing is lost to a screen reader.
		renderTabs({
			analysis: analysisWith({
				recommended: [{ type: "Blog Post", rationale: "fits" }],
			}),
			// Two safety-critical approvals, so they restrict EVERY type —
			// the count a reader sees on any tab is the same two questions.
			decisionThreads: [
				thread({ id: "t-name", subject: "the customer name" }),
				thread({
					id: "t-shot",
					decisionKind: "ASSET_APPROVAL",
					subject: "the screenshot",
				}),
			],
		});

		const tab = within(tablist()).getByRole("tab", {
			name: /blog post/i,
		});
		expect(within(tab).queryByText(/unresolved questions/i)).toBeNull();
	});

	it("says a draft is being written, so a reader elsewhere learns it finished", () => {
		// The four states had no "running", so a tab kept its old marks for the
		// whole of a generation while the panel under it said "Writing the
		// draft…". Someone who started a run and moved to another tab had
		// nothing to tell them it was done.
		renderTabs({
			drafts: [
				{
					postType: "BLOG_POST",
					latestReady: null,
					latestAttempt: {
						id: "d1",
						status: "GENERATING",
						isExpired: false,
						updatedAt: new Date(),
					},
					versions: [],
				},
			],
		});

		expect(
			within(tablist()).getByRole("tab", {
				name: /blog post.*generating/i,
			}),
		).toBeInTheDocument();
	});

	it("does not call a stranded run a running one", () => {
		// `isExpired` is the server's own answer to "is this really live". A
		// GENERATING row past its deadline is stranded, and a spinner on it
		// would never stop.
		renderTabs({
			drafts: [
				{
					postType: "BLOG_POST",
					latestReady: null,
					latestAttempt: {
						id: "d1",
						status: "GENERATING",
						isExpired: true,
						updatedAt: new Date(),
					},
					versions: [],
				},
			],
		});

		expect(
			within(tablist()).queryByRole("tab", {
				name: /blog post.*generating/i,
			}),
		).not.toBeInTheDocument();
	});

	it("names the analysis as the reason for a deferred type, not a question", () => {
		// The caution is still announced — what changed is that it says WHICH
		// of the three causes it is (Fizzy #1988). A type the analysis set
		// aside raises no question, so the old shared "Needs confirmation"
		// sent its reader to a questions tab with nothing in it to answer.
		renderTabs({
			analysis: analysisWith({
				deferred: [{ type: "Blog Post", rationale: "not yet" }],
			}),
		});

		expect(
			within(tablist()).getByRole("tab", {
				name: /blog post.*set aside by the planning analysis/i,
			}),
		).toBeInTheDocument();
		expect(
			within(tablist()).queryByRole("tab", {
				name: /blog post.*available/i,
			}),
		).not.toBeInTheDocument();
	});

	it("still announces the caution on a GENERATED tab the analysis deferred", () => {
		// THE case. `GENERATED` outranks `NEEDS_CONFIRMATION`, and 2A mints no
		// question for `deferred` — so a marker keyed on unresolved questions alone
		// would leave this tab silent about a real caution.
		renderTabs({
			analysis: analysisWith({
				deferred: [{ type: "Blog Post", rationale: "not yet" }],
			}),
			workingDrafts: [
				{
					postType: "BLOG_POST",
					hasBody: true,
					sourceOptionLabel: null,
					updatedAt: new Date(),
				},
			],
		});

		const tab = within(tablist()).getByRole("tab", {
			name: /blog post.*generated.*set aside by the planning analysis/i,
		});
		expect(tab).toBeInTheDocument();
	});

	it("does not mark content tabs for global approvals", () => {
		// The other side of the split: an unresolved approval that constrains
		// every content type is answerable, and keeps the original wording.
		renderTabs({
			analysis: analysisWith({}),
			decisionThreads: [
				{
					root: {
						kind: "QUESTION",
						status: "OPEN",
						decisionKind: "ASSET_APPROVAL",
						subject: "the latency chart",
					},
					replies: [],
				},
			],
		});

		expect(
			within(tablist()).getByRole("tab", {
				name: /blog post.*available/i,
			}),
		).toBeInTheDocument();
	});

	// #39. Every panel in this row opens on "No planning analysis yet — run one
	// on the Planning & Analysis tab", so before one exists there is nothing to
	// do in any of them. The row says so once instead of letting a reader find
	// out a tab at a time.
	//
	// MUTED, not disabled: generation itself still works without an analysis,
	// and a disabled tab would hide that from someone who wants to draft
	// anyway.
	it("marks the format tabs as awaiting an analysis, without disabling them", () => {
		renderTabs({ analysis: null });

		const tab = within(tablist()).getByRole("tab", {
			name: /short post \/ tweet.*needs analysis/i,
		});
		expect(tab).not.toBeDisabled();
	});

	it("drops the hint once an analysis exists", () => {
		renderTabs({
			analysis: analysisWith({
				recommended: [
					{ type: "Short Post / Tweet", rationale: "a crisp result" },
				],
			}),
		});

		expect(
			within(tablist()).queryByRole("tab", { name: /needs analysis/i }),
		).not.toBeInTheDocument();
	});

	it("never hints at a type that already has a draft", () => {
		// A generated tab is useful whatever the analysis says. Muting it would
		// hide real content behind a hint about something else.
		renderTabs({
			analysis: null,
			drafts: [
				{
					postType: "TWEET",
					latestAttempt: null,
					latestReady: {
						id: "d1",
						postType: "TWEET",
						version: 1,
						status: "READY",
						error: null,
						createdAt: new Date(),
						updatedAt: new Date(),
					},
				},
			] as Parameters<typeof buildGenerationTabModel>[0]["drafts"],
		});

		const tab = within(tablist()).getByRole("tab", {
			name: /short post \/ tweet/i,
		});
		expect(tab).toHaveAccessibleName(/generated/i);
		expect(tab).not.toHaveAccessibleName(/needs analysis/i);
	});

	it("keeps an AVAILABLE type plain but still names its state", () => {
		// The card says a not-recommended type "should not be visually
		// promoted", so it gets no badge — but the state must not be invisible
		// to a screen-reader user while being visible to a sighted one.
		renderTabs();

		expect(
			within(tablist()).getByRole("tab", {
				name: /short post \/ tweet.*available/i,
			}),
		).toBeInTheDocument();
	});
});

describe("GenerationTabs — panel content", () => {
	it("shows the analysis's own rationale (FR6/FR7)", () => {
		renderTabs({
			analysis: analysisWith({
				recommended: [
					{ type: "Short Post / Tweet", rationale: "a crisp result" },
				],
			}),
		});

		expect(
			within(screen.getByRole("tabpanel")).getByText(/a crisp result/i),
		).toBeInTheDocument();
	});

	it("says planning has not run rather than inventing a recommendation", () => {
		renderTabs({ analysis: null });

		expect(
			within(screen.getByRole("tabpanel")).getByText(
				/no planning analysis yet/i,
			),
		).toBeInTheDocument();
	});

	it("names an unresolved approval by SUBJECT, not by restating the question", () => {
		// The full question text and the control that answers it live on the
		// Summary & Questions tab. Both panels are mounted at once, so
		// restating it here would put the same sentence on the page twice with
		// only one of them actionable.
		renderTabs({ decisionThreads: [thread()] });

		expect(
			within(screen.getByRole("tabpanel")).getByText("the customer name"),
		).toBeInTheDocument();
		expect(
			within(screen.getByRole("tabpanel")).queryByText(
				/may we name the customer\?/i,
			),
		).not.toBeInTheDocument();
	});

	it("lists ONLY the restricting questions when the topic has a mix", async () => {
		// The case every earlier fixture missed by holding a single kind. An
		// earlier version filtered on the AGGREGATED `global` flag, so one
		// safety-critical question let EVERY unresolved thread through — including
		// the authorship question this list exists to keep out. A homogeneous
		// fixture cannot tell the two implementations apart.
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-critical",
					decisionKind: "CUSTOMER_NAME",
					subject: "the customer name",
				}),
				thread({
					id: "t-authorship",
					decisionKind: "AUTHORSHIP",
					subject: "who signs the post",
					content: "Who should be credited?",
				}),
				thread({
					id: "t-audience",
					decisionKind: "AUDIENCE_SCOPE",
					subject: "the audience",
					content: "Internal or external?",
				}),
			],
		});

		const listed = screen
			.getAllByRole("listitem")
			.map((li) => li.textContent);

		expect(listed).toEqual(["the customer name"]);
	});

	it("lists the safety-critical question and NOT a legacy CONTENT_TYPE one", async () => {
		// `CONTENT_TYPE` used to be the predicate's second arm, and this case
		// asserted both arms at once. It stopped being a restriction when the
		// inline checklist replaced the question and the panel began filtering
		// every such row out of the answerable list: a row nobody can answer
		// must not appear under "unresolved before drafting" either, or the
		// reader is told to clear something that is not on the page.
		//
		// The safety-critical arm stays in the case on purpose — it is what
		// proves the removal is scoped to one kind rather than to the list.
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-critical",
					decisionKind: "ASSET_APPROVAL",
					subject: "the architecture diagram",
				}),
				thread({
					id: "t-type",
					decisionKind: "CONTENT_TYPE",
					subject: "Blog Post",
				}),
				thread({
					id: "t-noise",
					decisionKind: "AUTHORSHIP",
					subject: "who signs the post",
				}),
			],
		});

		// Scoped to the LIST, not the page: "Blog Post" is also a tab label, and
		// a page-wide query cannot tell the restriction entry from the tab.
		const listed = screen
			.getAllByRole("listitem")
			.map((li) => li.textContent);

		expect(listed).toContain("the architecture diagram");
		expect(listed).not.toContain("Blog Post");
		expect(listed).not.toContain("who signs the post");
	});

	it("lists a CASE-STUDY-only restriction on that tab and NOWHERE else", async () => {
		// THE control for 2C-1's other half. `restrictingSubjects` used to be
		// computed ONCE for the whole strip with the post-type-agnostic
		// `isRestrictingThread` and handed as the same array to every panel; it
		// is now computed per panel with `restrictsPostType(thread, postType)`.
		//
		// `CLAIM_STRENGTH` is one of the three kinds that restrict ONLY a case
		// study, so it is the one thread that can tell the two implementations
		// apart. Both halves are asserted: without the negative one, "no 2B
		// behaviour changed" is unverified — a build that listed the question on
		// every tab would pass the positive half alone.
		const user = userEvent.setup();
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-claim",
					decisionKind: "CLAIM_STRENGTH",
					subject: "how strongly the result may be stated",
					content: "Is this number strong enough to claim?",
				}),
			],
		});

		// Tweet is the default tab. A claim-strength question does not constrain
		// a tweet — a tweet that cannot yet claim a number simply omits it — so
		// neither restriction section appears at all.
		expect(
			within(screen.getByRole("tabpanel")).queryByText(
				/unresolved approvals/i,
			),
		).not.toBeInTheDocument();
		expect(
			within(screen.getByRole("tabpanel")).queryByText(
				/unresolved questions that constrain this type/i,
			),
		).not.toBeInTheDocument();
		expect(
			within(screen.getByRole("tabpanel")).queryByText(
				"how strongly the result may be stated",
			),
		).not.toBeInTheDocument();

		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);

		expect(
			within(screen.getByRole("tabpanel")).getByText(
				/unresolved questions that constrain this type/i,
			),
		).toBeInTheDocument();
		expect(
			screen.getAllByRole("listitem").map((li) => li.textContent),
		).toContain("how strongly the result may be stated");
	});

	it("offers a way to act on an unresolved approval, not just a list of them", async () => {
		// It named what was outstanding and could do nothing about it: answering
		// lives on Summary & Questions, and a reader who wanted to act had to
		// find their own way back. The tab is CLIENT state rather than a route,
		// so the panel cannot link to it -- the page hands down the setter.
		//
		// Still not a GATE. Generation produces a safe, generalized draft and
		// says so, which is what UC4 asks for; turning an advisory into a block
		// on a product whose own rule is "write around it" is a different
		// feature.
		const user = userEvent.setup();
		const onReviewQuestions = vi.fn();
		renderTabs({
			decisionThreads: [thread({ subject: "the customer name" })],
			onReviewQuestions,
		});

		await user.click(
			screen.getByRole("button", { name: /review questions/i }),
		);
		expect(onReviewQuestions).toHaveBeenCalled();
	});

	it("splits the two restriction kinds the way the prompt does", async () => {
		// `buildCaseStudyLockedClauses` emits TWO blocks and its own comment
		// calls merging them "actively harmful". The approvals block says "NOT
		// approved for use … write around each one … or leave it out"; the
		// unresolved-questions block says "these are unsettled — do not resolve them
		// by assumption, do not assert either side". For an unresolved CLAIM_STRENGTH
		// or AUDIENCE_SCOPE question nothing is awaiting approval and the
		// generator does not generalize it away, so one merged list headed "a
		// draft will generalize rather than assert them" stated on the page
		// exactly the reading the prompt builder rejects — the
		// page-promises-one-thing / generator-does-another divergence
		// `publishing-restrictions.ts` exists to prevent.
		const user = userEvent.setup();
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-customer",
					decisionKind: "CUSTOMER_NAME",
					subject: "the customer name",
				}),
				thread({
					id: "t-audience",
					decisionKind: "AUDIENCE_SCOPE",
					subject: "who the piece is for",
				}),
			],
		});

		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);

		// Scoped to each section, so a build that rendered both subjects under
		// one heading cannot pass.
		const approvals = within(screen.getByRole("tabpanel"))
			.getByText(/unresolved approvals/i)
			.closest("section") as HTMLElement;
		const questions = within(screen.getByRole("tabpanel"))
			.getByText(/unresolved questions that constrain this type/i)
			.closest("section") as HTMLElement;

		expect(
			within(approvals)
				.getAllByRole("listitem")
				.map((li) => li.textContent),
		).toEqual(["the customer name"]);
		expect(
			within(questions)
				.getAllByRole("listitem")
				.map((li) => li.textContent),
		).toEqual(["who the piece is for"]);

		// And each section says what its own locked clause says. "Write around
		// each one" is right for an unapproved customer name and wrong for an
		// audience question, which is the whole reason for the split.
		expect(approvals).toHaveTextContent(/write around each one/i);
		expect(questions).toHaveTextContent(/not resolve them by assumption/i);
		expect(questions).not.toHaveTextContent(/write around each one/i);
	});

	it("still shows a shared restriction on every tab, 2C included", async () => {
		// The other direction: `restrictsPostType` starts with the shared
		// predicate, so moving the computation must not have narrowed a
		// safety-critical question to one tab.
		const user = userEvent.setup();
		renderTabs({ decisionThreads: [thread()] });

		expect(
			within(screen.getByRole("tabpanel")).getByText("the customer name"),
		).toBeInTheDocument();

		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);
		expect(
			within(screen.getByRole("tabpanel")).getByText("the customer name"),
		).toBeInTheDocument();
	});

	it("gives the two 2C types DIFFERENT restriction sets on the same thread", async () => {
		// The one case that can tell the two 2C extra sets apart.
		// `CODEBASE_DETAIL` restricts a Case Study — it describes the
		// implementation — and deliberately does NOT restrict a Stakeholder
		// Email, which is not where a codebase detail leaks and where a third
		// entry under "unresolved questions" on every technical topic would train the
		// reader past the two that do apply.
		//
		// Without this, a build that computed the list ONCE per phase rather
		// than once per panel — the tempting shortcut when a second 2C type
		// arrives — would pass every other case in this file.
		const user = userEvent.setup();
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-codebase",
					decisionKind: "CODEBASE_DETAIL",
					subject: "how much of the resolver to show",
					content: "How much implementation may we describe?",
				}),
				thread({
					id: "t-audience",
					decisionKind: "AUDIENCE_SCOPE",
					subject: "who this update is addressed to",
					content: "Internal or external?",
				}),
			],
		});

		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);
		const onCaseStudy = screen
			.getAllByRole("listitem")
			.map((li) => li.textContent);
		expect(onCaseStudy).toContain("how much of the resolver to show");
		expect(onCaseStudy).toContain("who this update is addressed to");

		await user.click(
			within(tablist()).getByRole("tab", { name: /stakeholder email/i }),
		);
		const onEmail = screen
			.getAllByRole("listitem")
			.map((li) => li.textContent);
		expect(onEmail).toContain("who this update is addressed to");
		expect(onEmail).not.toContain("how much of the resolver to show");
	});

	it("still shows a shared restriction on the stakeholder email tab", async () => {
		// The other direction: `restrictsPostType` starts with the shared
		// predicate, so giving this type an extra set must not have narrowed a
		// safety-critical question away from it.
		const user = userEvent.setup();
		renderTabs({ decisionThreads: [thread()] });

		await user.click(
			within(tablist()).getByRole("tab", { name: /stakeholder email/i }),
		);
		expect(
			within(screen.getByRole("tabpanel")).getByText("the customer name"),
		).toBeInTheDocument();
	});

	it("DOES offer a generate control on the case study tab", async () => {
		const user = userEvent.setup();
		renderTabs();

		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);
		expect(
			screen.getByRole("button", { name: /generate case study/i }),
		).toBeInTheDocument();
	});

	it("DOES offer a generate control on the stakeholder email tab", async () => {
		// The positive half of activating the tab. `toBeEnabled()` above passes
		// just as well on a build where the panel failed to mount at all and the
		// tab opened onto nothing.
		const user = userEvent.setup();
		renderTabs();

		await user.click(
			within(tablist()).getByRole("tab", { name: /stakeholder email/i }),
		);
		expect(
			screen.getByRole("button", { name: /generate stakeholder email/i }),
		).toBeInTheDocument();
	});

	it("DOES offer a generate control on the blog post tab", async () => {
		// This case has now been inverted twice, and the history is the point.
		// 2B-1 asserted the absence of a generate control on BOTH live tabs,
		// which was right for a slice that shipped no generation. 2B-2 kept the
		// half that still held — blog. 2B-3 ships the blog generation FR11 asks
		// for, so the assertion flips: what would be a regression now is the
		// control being missing, not present.
		const user = userEvent.setup();
		renderTabs();

		await user.click(
			within(tablist()).getByRole("tab", { name: /blog post/i }),
		);
		expect(
			screen.getByRole("button", { name: /generate blog post/i }),
		).toBeInTheDocument();
		// And the 2B-1 placeholder it replaced is gone rather than merely
		// hidden behind it.
		expect(
			within(screen.getByRole("tabpanel")).queryByText(
				/arrives in the next release/i,
			),
		).not.toBeInTheDocument();
	});

	it("DOES offer a generate control on the short post tab", async () => {
		// The positive half. Without it the case above passes just as well on a
		// build where the short post panel failed to mount at all.
		renderTabs();

		expect(
			screen.getByRole("button", { name: /generate short post/i }),
		).toBeInTheDocument();
	});

	it("DOES offer a generate control on the Newsletter Blurb tab", async () => {
		// Spec §11's named case, INHERITED from Task 9: the tab it asserts on
		// does not exist until the type joins `GENERATION_ACTIVE_POST_TYPES`
		// and its arm lands in `GenerationPanel`'s chain, so it is written in
		// the commit that does both. This is the reader-level half of the
		// pairing rule: the static guard above matches `postType === "…"` as
		// plain TEXT over the whole file, so it stays green for any arm whose
		// text survives while its branch cannot fire — commented out, moved
		// outside `GenerationPanel`'s chain, or gated off. MEASURED: appending
		// `&& false` to the arm's condition left the guard GREEN and reddened
		// this case alone. Deleting the arm outright reddens both.
		const user = userEvent.setup();
		renderTabs();

		await user.click(
			within(tablist()).getByRole("tab", { name: /newsletter blurb/i }),
		);
		expect(
			screen.getByRole("button", { name: /generate newsletter blurb/i }),
		).toBeInTheDocument();
	});

	it("hands a saved blog draft to the blog panel, which shows the body itself", async () => {
		// This case used to assert the GENERIC draft-state line ("you have a
		// saved draft for this content type"), retargeted from TWEET to
		// BLOG_POST in 2B-2 as each tab got a panel of its own. 2B-3 panelled
		// the last one, so that line has no remaining caller and the component
		// behind it was removed with this change.
		//
		// What is worth asserting HERE is the wiring rather than the panel's
		// own rendering: that this component routes the right working draft to
		// the right tab. The panel's behaviour is
		// `publishing-blog-post-panel.test.tsx`.
		const user = userEvent.setup();
		renderTabs({
			workingDrafts: [
				{
					postType: "BLOG_POST",
					hasBody: true,
					body: "A saved blog draft.",
					sourceDraftId: null,
					sourceOptionLabel: null,
					updatedAt: new Date(),
				},
			],
		});

		await user.click(
			within(tablist()).getByRole("tab", { name: /blog post/i }),
		);
		expect(
			screen.getByRole("textbox", { name: /working blog post/i }),
		).toHaveValue("A saved blog draft.");
	});
});

describe("GenerationTabs — degraded read", () => {
	it("keeps the tabs usable when the draft read failed", () => {
		renderTabs({ hasError: true });

		// The tab strip itself still works — the recommendation context comes
		// from a DIFFERENT query, so one failing read must not blank the lot.
		// The banner that says so is the page's, and is asserted in
		// `publishing-topic-item-page.test.tsx`.
		expect(
			within(tablist()).getByRole("tab", { name: /blog post/i }),
		).toBeEnabled();
	});

	it("never claims a type is generated when the read failed", () => {
		renderTabs({
			hasError: true,
			workingDrafts: [
				{
					postType: "TWEET",
					hasBody: true,
					sourceOptionLabel: null,
					updatedAt: new Date(),
				},
			],
		});

		expect(
			within(tablist()).queryByRole("tab", {
				name: /short post \/ tweet.*generated/i,
			}),
		).not.toBeInTheDocument();
	});
});

/**
 * "Changed since last visit" (#46).
 *
 * The tabs already carried GENERATED and NEEDS CONFIRMATION — facts about the
 * DRAFT. This is a fact about YOUR last visit, so it sits beside them rather
 * than replacing one: both can be true of the same tab.
 *
 * Compared against the draft's own timestamps and never the topic's. A topic
 * changes for many reasons — a status flip, an assignee, an answered question —
 * and none of them is a reason to say a blog post has changed.
 */
describe("GenerationTabs — changed since last visit", () => {
	const draftAt = (updatedAt: Date) =>
		[
			{
				postType: "TWEET",
				latestAttempt: null,
				latestReady: {
					id: "d1",
					postType: "TWEET",
					version: 1,
					status: "READY",
					error: null,
					createdAt: updatedAt,
					updatedAt,
				},
			},
		] as Parameters<typeof buildGenerationTabModel>[0]["drafts"];

	it("marks a tab whose draft moved after the last visit", () => {
		renderTabs({
			drafts: draftAt(new Date("2026-09-02T00:00:00Z")),
			readMarkers: { TWEET: new Date("2026-09-01T00:00:00Z") },
		});

		expect(
			within(tablist()).getByRole("tab", {
				name: /short post \/ tweet.*changed/i,
			}),
		).toBeInTheDocument();
	});

	it("stays quiet when the visit came after the change", () => {
		renderTabs({
			drafts: draftAt(new Date("2026-09-01T00:00:00Z")),
			readMarkers: { TWEET: new Date("2026-09-02T00:00:00Z") },
		});

		expect(
			within(tablist()).queryByRole("tab", { name: /changed/i }),
		).not.toBeInTheDocument();
	});

	it("says nothing about a tab nobody has ever opened", () => {
		// Absent means "not changed", not "changed": a tab never visited is
		// new, and RECOMMENDED already says so. Two markers for one state is
		// noise.
		renderTabs({
			drafts: draftAt(new Date("2026-09-02T00:00:00Z")),
			readMarkers: {},
		});

		expect(
			within(tablist()).queryByRole("tab", { name: /changed/i }),
		).not.toBeInTheDocument();
	});

	it("claims nothing when the drafts read failed", () => {
		// The caller's banner already says the state could not load. A badge
		// derived from data that did not arrive is worse than silence.
		renderTabs({
			drafts: draftAt(new Date("2026-09-02T00:00:00Z")),
			readMarkers: { TWEET: new Date("2026-09-01T00:00:00Z") },
			hasError: true,
		});

		expect(
			within(tablist()).queryByRole("tab", { name: /changed/i }),
		).not.toBeInTheDocument();
	});
});

describe("GenerationTabs — naming an unresolved approval (Fizzy #1988)", () => {
	it("names a blank-subject approval by its kind instead of rendering an empty bullet", async () => {
		// The one member-visible divergence this slice closes. `??` catches
		// only null, so a whitespace-only subject reached the list as "   "
		// and painted as an empty <li> — while the prompt named the kind.
		const user = userEvent.setup();
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-blank",
					decisionKind: "CUSTOMER_NAME",
					subject: "   ",
				}),
			],
		});
		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);
		const approvals = within(screen.getByRole("tabpanel"))
			.getByText(/unresolved approvals/i)
			.closest("section") as HTMLElement;
		expect(
			within(approvals)
				.getAllByRole("listitem")
				.map((li) => li.textContent),
		).toEqual(["Customer name"]);
	});

	it("folds a multiline subject in the compared string", async () => {
		// Asserted on textContent, NOT via getByText: RTL's default normalizer
		// collapses whitespace, so `getByText("first second")` matches the
		// pre-fix DOM too and the case could not fail. The tab's RENDER never
		// showed the difference either way — HTML collapses the newline inside
		// <li> — so what this pins is the string the tab and the prompt now
		// share, which is the point of the convergence.
		const user = userEvent.setup();
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-multiline",
					decisionKind: "CUSTOMER_NAME",
					subject: "first\nsecond",
				}),
			],
		});
		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);
		const approvals = within(screen.getByRole("tabpanel"))
			.getByText(/unresolved approvals/i)
			.closest("section") as HTMLElement;
		const labels = within(approvals)
			.getAllByRole("listitem")
			.map((li) => li.textContent);
		expect(labels).toEqual(["first second"]);
		expect(labels[0]).not.toContain("\n");
	});

	it("delegates the label to the shared function", async () => {
		const { decisionLabel } = await import(
			"@repo/utils/publishing-restrictions"
		);
		const user = userEvent.setup();
		renderTabs({
			decisionThreads: [
				thread({
					id: "t-delegate",
					decisionKind: "CUSTOMER_NAME",
					subject: "Acme Corp",
				}),
			],
		});
		await user.click(
			within(tablist()).getByRole("tab", { name: /case study/i }),
		);
		expect(decisionLabel).toHaveBeenCalledWith(
			"Acme Corp",
			"CUSTOMER_NAME",
		);
	});

	it("declares no local humanizer anywhere in the publishing-suite directory", () => {
		// FR6(c). The divergence this slice closes was created exactly once, by
		// writing a local copy of the shared humanizer. This makes writing a
		// second one red.
		//
		// EVERY file in the directory, not just this component. A guard whose
		// name says "anywhere in the directory" while it reads one file is a
		// false claim of the kind this whole slice exists to remove — and a
		// sibling panel is exactly where the next copy would be written.
		//
		// LIMITS, stated rather than implied. It catches a NAMED declaration.
		// It does not catch an inlined ternary reproducing the same fallback
		// (FR7's site is that shape), and it does not catch a copy placed
		// outside this directory. The honest claim is "the shape that actually
		// happened is now red", not "divergence is impossible".
		//
		// Declarations, not occurrences: anchoring to `function`/`const` keeps
		// the guard off prose and comments.
		const declarations = [
			/^\s*(?:export\s+)?(?:async\s+)?function\s+\w*humanize\w*/im,
			/^\s*(?:export\s+)?const\s+\w*humanize\w*\s*[:=]/im,
		];
		const suiteDir = path.resolve(
			repoRoot,
			"apps/web/modules/saas/projects/components/publishing-suite",
		);
		const offenders: string[] = [];
		for (const entry of readdirSync(suiteDir)) {
			if (!/\.tsx?$/.test(entry)) {
				continue;
			}
			const source = readFileSync(path.join(suiteDir, entry), "utf8");
			if (declarations.some((rx) => rx.test(source))) {
				offenders.push(entry);
			}
		}
		// Named rather than counted, so a failure says WHICH file to look at.
		expect(offenders).toEqual([]);
	});
});

it("marks tabs affected by a type-specific question and preserves Changed on the updated draft", () => {
	const model = buildGenerationTabModel({
		analysis: null,
		drafts: [],
		workingDrafts: [],
		decisionThreads: [
			thread({
				decisionKind: "CODEBASE_DETAIL",
				subject: "Example technical detail",
			}),
		],
		hasError: false,
	});
	expect(model.byPostType.get("CASE_STUDY")?.attention.typeQuestion).toBe(
		true,
	);
	expect(model.restrictions.countByPostType.get("CASE_STUDY")).toBe(1);
	renderTabs({
		readMarkers: { CASE_STUDY: "2025-01-01" },
		decisionThreads: [
			thread({
				decisionKind: "CODEBASE_DETAIL",
				subject: "Example technical detail",
			}),
		],
		drafts: [
			{
				postType: "CASE_STUDY",
				latestReady: {
					id: "example-ready",
					version: 2,
					status: "READY",
					createdAt: "2026-01-01",
					updatedAt: "2026-01-01",
				},
				latestAttempt: null,
				versions: [],
			},
		],
	});
	const tabs = within(tablist());
	const caseStudy = tabs.getByRole("tab", {
		name: /case study.*needs confirmation/i,
	});
	expect(caseStudy).toHaveAccessibleName(/changed since your last visit/i);
	expect(within(caseStudy).getByText("Changed")).toBeVisible();
	expect(
		tabs.getByRole("tab", {
			name: /webinar \/ demo script.*needs confirmation/i,
		}),
	).toBeVisible();
	expect(
		tabs.getByRole("tab", {
			name: /video walkthrough script.*needs confirmation/i,
		}),
	).toBeVisible();
	expect(
		tabs.getAllByRole("tab", { name: /needs confirmation/i }),
	).toHaveLength(3);
	expect(
		tabs.getAllByRole("tab", { name: /changed since your last visit/i }),
	).toEqual([caseStudy]);
});

it("places the Advanced caution paragraph at the top of the content panel", async () => {
	const user = userEvent.setup();
	renderTabs({
		decisionThreads: [
			thread({
				decisionKind: "CODEBASE_DETAIL",
				subject: "Example technical detail",
			}),
		],
	});
	await user.click(
		within(tablist()).getByRole("tab", { name: /case study/i }),
	);
	const caution = within(screen.getByRole("tabpanel")).getByText(
		"Needs confirmation — unresolved questions or approvals constrain this draft.",
	);
	expect(caution).toBeVisible();
	expect(caution.parentElement?.firstElementChild).toBe(caution);
});
