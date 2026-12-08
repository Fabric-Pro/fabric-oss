/**
 * BacklogChangeProposal — investigation findings.
 *
 * The investigation that ran before review is stored on the proposal and
 * reaches each change card through the proposal-level `investigation` prop,
 * matched by `ref.index`. Read-only review material: it never gates Apply.
 */

import type { ProposalInvestigation } from "@repo/agent-types";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import * as axeMatchers from "vitest-axe/matchers";

expect.extend(axeMatchers);

vi.mock("../../../../../shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			stories: {
				checkPmSyncConflicts: vi
					.fn()
					.mockResolvedValue({ results: [] }),
				retryPmSyncBatch: vi.fn(),
			},
		},
	},
}));

vi.mock("@analytics", () => ({
	useAnalytics: () => ({ trackEvent: vi.fn() }),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", async (orig) => ({
	...(await orig<Record<string, unknown>>()),
	useBasePath: () => "/app/acme",
}));

import {
	BacklogChangeProposal,
	type ChangeItem,
} from "../BacklogChangeProposal";
import { renderWithQueryClient } from "./render-with-query-client";

function buildChange(overrides: Partial<ChangeItem> = {}): ChangeItem {
	return {
		type: "bug",
		action: "create",
		title: { to: "Export button does nothing" },
		reasoning: "Reported in the weekly sync.",
		sourceContext: "meeting_transcript",
		...overrides,
	};
}

function doneInvestigation(
	overrides: Partial<ProposalInvestigation> = {},
): ProposalInvestigation {
	return {
		status: "done",
		checkedAt: "2026-12-04T10:00:00.000Z",
		snapshots: [
			{
				repository: "example-org/app",
				branch: "main",
				commitSha: "0123456789abcdef",
			},
		],
		changes: [
			{
				ref: { index: 1, title: "Export button does nothing" },
				summary: "Export is hidden on purpose for read-only members.",
				verdict: "works_as_designed",
				answers: [],
				affected: [
					{
						ref: "src/export/button.ts",
						lines: "12-20",
						describes: "export button visibility check",
						problem:
							"The button is disabled for read-only members.",
						current: "if (!canEdit) return null;",
						proposed:
							"Show a tooltip explaining why export is off.",
					},
				],
				conflicts: [],
				blockers: [],
				openQuestions: [
					{ question: "Should readers export?", askWhom: "product" },
				],
			},
		],
		...overrides,
	};
}

function renderProposal(
	props: Partial<React.ComponentProps<typeof BacklogChangeProposal>> = {},
) {
	return renderWithQueryClient(
		<BacklogChangeProposal
			summary="Test proposal"
			contextSummary="Captured from a meeting"
			changes={
				props.changes ?? [
					buildChange({
						title: { to: "Untouched change" },
						type: "feature",
					}),
					buildChange(),
				]
			}
			projectId="proj_1"
			hasPMTool={false}
			onApprove={vi.fn()}
			onReject={vi.fn()}
			{...props}
		/>,
	);
}

describe("BacklogChangeProposal investigation", () => {
	it("shows the findings on the change they belong to", async () => {
		const { container } = renderProposal({
			investigation: doneInvestigation(),
		});

		expect(
			screen.getByText(
				"Export is hidden on purpose for read-only members.",
			),
		).toBeInTheDocument();
		expect(screen.getAllByRole("region")).toHaveLength(1);
		expect(
			screen.getByText("src/export/button.ts:12-20"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Show a tooltip explaining why export is off."),
		).toBeInTheDocument();
		expect(await axe(container)).toHaveNoViolations();
	});

	it("shows a status line while the investigation runs", () => {
		renderProposal({
			investigation: {
				status: "running",
				checkedAt: new Date().toISOString(),
				snapshots: [],
				changes: [],
			},
		});

		expect(screen.getByText(/running/)).toBeInTheDocument();
	});

	it("says when the investigation did not run", () => {
		renderProposal({
			investigation: {
				status: "failed",
				checkedAt: "2026-12-04T10:00:00.000Z",
				snapshots: [],
				changes: [],
				error: "The investigation could not run.",
			},
		});

		expect(screen.getByText(/failed/)).toBeInTheDocument();
		expect(screen.queryByRole("region")).not.toBeInTheDocument();
	});

	it("offers Re-run investigation once a run has finished", async () => {
		const onRerun = vi.fn();
		renderProposal({
			investigation: doneInvestigation(),
			onRerunInvestigation: onRerun,
		});

		screen.getByRole("button", { name: /rerun/ }).click();

		expect(onRerun).toHaveBeenCalledTimes(1);
	});

	it("hides Re-run while a run is going and shows a start error", () => {
		renderProposal({
			investigation: {
				status: "running",
				checkedAt: new Date().toISOString(),
				snapshots: [],
				changes: [],
			},
			onRerunInvestigation: vi.fn(),
			rerunInvestigationError: "Could not start: busy",
		});

		expect(screen.queryByRole("button", { name: /rerun/ })).toBeNull();
		expect(screen.getByText("Could not start: busy")).toBeInTheDocument();
	});

	it("offers to start one when none ran", () => {
		renderProposal({ onRerunInvestigation: vi.fn() });

		expect(
			screen.getByRole("button", { name: /start/ }),
		).toBeInTheDocument();
	});

	it("shows an item's need score and pre-investigates that item alone", () => {
		const onItem = vi.fn();
		renderProposal({
			investigation: {
				status: "done",
				checkedAt: "2026-12-04T10:00:00.000Z",
				snapshots: [],
				changes: [],
				assessments: [
					{
						ref: { index: 0 },
						score: 70,
						reason: "Asks where the toggle lives.",
						questions: ["Where?"],
					},
					{
						ref: { index: 1 },
						score: 10,
						reason: "A new build.",
						questions: [],
					},
				],
				threshold: 80,
			},
			onInvestigateItem: onItem,
		});

		expect(
			screen.getByText(/Asks where the toggle lives/),
		).toBeInTheDocument();
		// A score below 30 shows nothing.
		expect(screen.queryByText(/A new build/)).toBeNull();
		screen.getByRole("button", { name: /runItem/ }).click();
		expect(onItem).toHaveBeenCalledWith(0);
	});

	it("renders nothing without an investigation", () => {
		renderProposal();

		expect(screen.queryByRole("region")).not.toBeInTheDocument();
	});
});
