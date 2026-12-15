import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { expect, it, vi } from "vitest";
import { MeetingExcerpt, MeetingSourceNote } from "../DecisionDetailSheet";
import { MeetingCandidatesStrip } from "../DecisionsList";

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			architectureDecisions: { get: { queryOptions: () => ({}) } },
		},
	},
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({}) }));
vi.mock("@saas/projects/hooks/use-stories-by-last-edit", () => ({
	useStoriesByLastEdit: () => ({
		stories: [
			{
				id: "example-story",
				identifier: "EX-1",
				title: "Invoice export",
			},
		],
	}),
}));
const candidates = ["Omit internal notes", "Retain invoice numbers"].map(
	(text, decisionIndex) => ({
		transcriptId: "example-transcript",
		decisionIndex,
		sourceRevision: String(decisionIndex).repeat(64),
		text,
		meetingSubject: "Export",
		meetingDate: null,
	}),
);
function mount(canEdit = true) {
	const onCreate = vi.fn();
	render(
		<NuqsTestingAdapter>
			<MeetingCandidatesStrip
				initiallyOpen
				candidates={candidates}
				projectId="example-project"
				canEdit={canEdit}
				creating={false}
				dismissing={false}
				onCreate={onCreate}
				onDismiss={vi.fn()}
				onOpenDecision={vi.fn()}
			/>
		</NuqsTestingAdapter>,
	);
	return onCreate;
}
const click = (name: string) =>
	userEvent.click(screen.getByRole("button", { name }));
async function choose() {
	await userEvent.click(screen.getAllByRole("button", { name: "Review" })[0]);
	await click("Link a feature or bug");
	await userEvent.click(
		screen.getByRole("button", { name: /Invoice export/ }),
	);
}
it("only creates the selected linked draft on explicit confirmation", async () => {
	const create = mount();
	await choose();
	expect(create).not.toHaveBeenCalled();
	await click("Create linked draft");
	expect(create).toHaveBeenCalledWith({
		...candidates[0],
		storyId: "example-story",
	});
});
it("discards the link on cancel and never reuses it on a different suggestion", async () => {
	const create = mount();
	await choose();
	await click("Cancel");
	await userEvent.click(screen.getAllByRole("button", { name: "Review" })[1]);
	await click("Create draft");
	expect(create).toHaveBeenCalledTimes(1);
	expect(create).toHaveBeenCalledWith(candidates[1]);
});
it("does not offer drafting or dismissal to a reader", () => {
	mount(false);
	expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
	expect(
		screen.queryByRole("button", { name: "Dismiss suggestion" }),
	).toBeNull();
});

it("keeps the reviewed text separate from the latest meeting and links both destinations", () => {
	const sourceMetadata = {
		transcriptRef: "example&id",
		workItem: { id: "example-story", identifier: "EX-1" },
		originalText: "Invoice notes are private.",
		sourceRevision: "f".repeat(64),
	};
	render(
		<>
			<MeetingSourceNote sourceMetadata={sourceMetadata} />
			<MeetingExcerpt sourceMetadata={sourceMetadata} />
		</>,
	);
	expect(
		screen
			.getByRole("link", { name: "View source meeting" })
			.getAttribute("href"),
	).toMatch(/meeting-digest&meeting=example%26id$/);
	expect(screen.getByText("EX-1").getAttribute("href")).toMatch(
		/stories\/example-story$/,
	);
	expect(screen.getByText("ffffffffff")).toBeInTheDocument();
	expect(screen.getByText("Invoice notes are private.")).toBeInTheDocument();
});

it.each([
	["example-transcript", false, "Omit internal notes"],
	["missing", false, "No pending suggestions for this meeting."],
	["missing", true, "Could not load meeting suggestions."],
] as const)(
	"filters by meeting and clears the filter for %s, error=%s",
	async (id, isError, label) => {
		const other = { ...candidates[1], transcriptId: "other" };
		render(
			<NuqsTestingAdapter searchParams={{ decisionMeeting: id }}>
				<MeetingCandidatesStrip
					initiallyOpen
					candidates={[candidates[0], other]}
					projectId="example-project"
					isSuccess={!isError}
					isError={isError}
					canEdit={false}
					creating={false}
					dismissing={false}
					onCreate={vi.fn()}
					onDismiss={vi.fn()}
					onOpenDecision={vi.fn()}
				/>
			</NuqsTestingAdapter>,
		);
		expect(screen.getByText(label)).toBeInTheDocument();
		expect(screen.queryByText(other.text)).toBeNull();
		await click("Show all meetings");
		expect(await screen.findByText(other.text)).toBeInTheDocument();
	},
);
