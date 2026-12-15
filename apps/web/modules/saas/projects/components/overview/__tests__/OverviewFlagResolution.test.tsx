/**
 * Resolving a Stale or Conflicting flag, and choosing among an addition's
 * alternatives (Fizzy #2188): each control maps to exactly one decision, and
 * an edit sends the field the flag puts in question.
 *
 * Copy resolves against the real `en.json`, so a missing key fails here.
 */

import type { OverviewRecommendationView } from "@repo/api/modules/projects/lib/overview/view-schema";
import type { OverviewClassification } from "@repo/utils/project-overview";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFlag, makeRecommendation, PROJECT_ID } from "./overview-fixtures";

vi.mock("next-intl", async (importOriginal) => {
	const actual = await importOriginal<typeof import("next-intl")>();
	const { default: en } = await import("@repo/i18n/translations/en.json");
	return {
		...actual,
		useTranslations: (namespace: string) =>
			actual.createTranslator({ locale: "en", messages: en, namespace }),
	};
});

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org_1",
		organizationSlug: "example-org",
		basePath: "/app/example-org",
	}),
}));

import { OverviewRecommendationCard } from "../OverviewRecommendationCard";

const onDecide = vi.fn();

function renderCard(
	recommendation: OverviewRecommendationView,
	targetClassification?: OverviewClassification,
) {
	return render(
		<OverviewRecommendationCard
			recommendation={recommendation}
			targetClassification={targetClassification}
			projectId={PROJECT_ID}
			brief="A synthetic brief."
			selectable={recommendation.kind !== "FLAG_ITEM"}
			selected={false}
			onSelectedChange={vi.fn()}
			busy={false}
			onDecide={onDecide}
		/>,
	);
}

beforeEach(() => {
	onDecide.mockReset();
	onDecide.mockResolvedValue("settled");
});

describe("OverviewFlagResolution — Keep and Remove (Fizzy #2188)", () => {
	it("offers no Apply the suggestion without a suggested value, and sends keep or remove", async () => {
		renderCard(makeFlag({ flagType: "STALE", conflictSubject: "TEXT" }));

		expect(
			screen.queryByRole("button", { name: "Apply the suggestion" }),
		).not.toBeInTheDocument();

		await userEvent.click(
			screen.getByRole("button", { name: "Keep as it is" }),
		);
		expect(onDecide).toHaveBeenLastCalledWith({ decision: "keep" });

		await userEvent.click(
			screen.getByRole("button", { name: "Remove the item" }),
		);
		expect(onDecide).toHaveBeenLastCalledWith({ decision: "remove" });
		expect(onDecide).toHaveBeenCalledTimes(2);
	});

	it("applies a suggested value with a plain accept", async () => {
		renderCard(
			makeFlag({
				flagType: "STALE",
				conflictSubject: "TEXT",
				suggestedValue: "Valkey",
			}),
		);

		expect(screen.getByText("Valkey")).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: "Apply the suggestion" }),
		);
		expect(onDecide).toHaveBeenCalledWith({ decision: "accept" });
	});
});

describe("OverviewFlagResolution — Edit by what is in question (Fizzy #2188)", () => {
	it("edits a horizon conflict with the horizon select and sends the chosen horizon", async () => {
		renderCard(
			makeFlag(
				{ flagType: "CONFLICTING", conflictSubject: "HORIZON" },
				{ section: "goals", targetLabel: "Ship v1" },
			),
		);

		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		await userEvent.click(
			screen.getByRole("combobox", { name: "Horizon" }),
		);
		await userEvent.click(
			await screen.findByRole("option", { name: "Long-Term" }),
		);
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));

		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "horizon", value: "LONG_TERM" },
		});
	});

	it("edits a classification conflict with the classification toggle", async () => {
		renderCard(
			makeFlag({
				flagType: "CONFLICTING",
				conflictSubject: "CLASSIFICATION",
			}),
		);

		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		await userEvent.click(screen.getByRole("radio", { name: "To Be" }));
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));

		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "classification", value: "TO_BE" },
		});
	});

	it("preselects no classification when a classification flag has no suggestion", async () => {
		renderCard(
			makeFlag({
				flagType: "CONFLICTING",
				conflictSubject: "CLASSIFICATION",
			}),
			"AS_IS",
		);

		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		expect(screen.getByRole("radio", { name: "To Be" })).not.toBeChecked();
		expect(screen.getByRole("radio", { name: "As Is" })).not.toBeChecked();
		expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();

		await userEvent.click(screen.getByRole("radio", { name: "To Be" }));
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));
		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "classification", value: "TO_BE" },
		});
	});

	it("offers to confirm As Is as current when the editor picks As Is and no source supports it", async () => {
		renderCard(
			makeFlag(
				{ flagType: "CONFLICTING", conflictSubject: "CLASSIFICATION" },
				{ evidence: [{ kind: "CODE_FILE", access: "unavailable" }] },
			),
		);

		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		await userEvent.click(screen.getByRole("radio", { name: "As Is" }));
		await userEvent.click(
			screen.getByRole("button", { name: "Confirm as current" }),
		);

		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "classification", value: "AS_IS" },
			confirmAsCurrent: true,
		});
	});

	it("chooses a project type from the fixed list", async () => {
		renderCard(
			makeFlag(
				{ flagType: "STALE", conflictSubject: "TEXT" },
				{ section: "projectTypes", targetLabel: "web" },
			),
		);

		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		await userEvent.click(
			screen.getByRole("combobox", { name: "New text" }),
		);
		await userEvent.click(
			await screen.findByRole("option", { name: "Mobile App" }),
		);
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));

		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "text", value: "mobile" },
		});
	});

	it("edits a stale text flag as text", async () => {
		renderCard(makeFlag({ flagType: "STALE", conflictSubject: "TEXT" }));

		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		const field = screen.getByLabelText("New text");
		expect(field).toHaveValue("Redis");
		await userEvent.clear(field);
		await userEvent.type(field, "Redis 7");
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));

		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "text", value: "Redis 7" },
		});
	});

	it("keeps the draft after a failed call and clears it after a refusal", async () => {
		renderCard(makeFlag({ flagType: "STALE", conflictSubject: "TEXT" }));
		await userEvent.click(screen.getByRole("button", { name: "Edit" }));

		onDecide.mockResolvedValueOnce("failed");
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));
		expect(screen.getByLabelText("New text")).toBeInTheDocument();

		onDecide.mockResolvedValueOnce("refused");
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));
		expect(screen.queryByLabelText("New text")).not.toBeInTheDocument();
	});
});

describe("OverviewFlagResolution — new text for an As Is item (Fizzy #2188)", () => {
	const NOTE =
		"No source still supports As Is, so applying it stores To Be unless you confirm it as current.";
	const textFlag = (
		overrides: Partial<OverviewRecommendationView> = {},
	): OverviewRecommendationView =>
		makeFlag(
			{
				flagType: "STALE",
				conflictSubject: "TEXT",
				suggestedValue: "Valkey",
			},
			overrides,
		);

	it("says the suggestion lands To Be and confirms it as current when no source supports As Is", async () => {
		renderCard(
			textFlag({
				evidence: [
					{ kind: "GENERATED_DOCUMENT", access: "unavailable" },
				],
			}),
			"AS_IS",
		);

		expect(screen.getByText(NOTE)).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: "Confirm as current" }),
		);
		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			confirmAsCurrent: true,
		});
	});

	it("confirms an edited text as current", async () => {
		renderCard(textFlag(), "AS_IS");

		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		const field = screen.getByLabelText("New text");
		await userEvent.clear(field);
		await userEvent.type(field, "Valkey 8");
		expect(screen.getByText(NOTE)).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: "Confirm as current" }),
		);

		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "text", value: "Valkey 8" },
			confirmAsCurrent: true,
		});
	});

	it("offers no confirm without a suggestion until the reviewer changes the text", async () => {
		renderCard(
			makeFlag({ flagType: "STALE", conflictSubject: "TEXT" }),
			"AS_IS",
		);

		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Confirm as current" }),
		).not.toBeInTheDocument();

		// The editor opens on the current text: applying it changes nothing.
		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		expect(screen.getByLabelText("New text")).toHaveValue("Redis");
		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();

		await userEvent.type(screen.getByLabelText("New text"), " 7");
		expect(screen.getByText(NOTE)).toBeVisible();
		expect(
			screen.getByRole("button", { name: "Confirm as current" }),
		).toBeVisible();
	});

	it("treats a case or spacing fix as the same text", async () => {
		renderCard(
			makeFlag({
				flagType: "STALE",
				conflictSubject: "TEXT",
				suggestedValue: "  redis ",
			}),
			"AS_IS",
		);

		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
		await userEvent.click(
			screen.getByRole("button", { name: "Apply the suggestion" }),
		);
		expect(onDecide).toHaveBeenCalledWith({ decision: "accept" });
	});

	it("shows neither on a To Be item, nor with no item found", async () => {
		const { unmount } = renderCard(textFlag(), "TO_BE");
		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Confirm as current" }),
		).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Edit" }));
		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Confirm as current" }),
		).not.toBeInTheDocument();
		unmount();

		renderCard(textFlag());
		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Confirm as current" }),
		).not.toBeInTheDocument();
	});

	it("shows neither while a source that supports As Is is still there", async () => {
		renderCard(
			textFlag({
				evidence: [
					{
						kind: "CODE_FILE",
						access: "open",
						sourceId: "file-1",
						label: "package.json",
						sourceUpdatedAt: "2026-12-01T10:00:00.000Z",
					},
				],
			}),
			"AS_IS",
		);

		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
		await userEvent.click(
			screen.getByRole("button", { name: "Apply the suggestion" }),
		);
		expect(onDecide).toHaveBeenCalledWith({ decision: "accept" });
		expect(
			screen.queryByRole("button", { name: "Confirm as current" }),
		).not.toBeInTheDocument();
	});

	it("leaves a classification flag as it was: the target's classification does not matter", async () => {
		renderCard(
			makeFlag({
				flagType: "CONFLICTING",
				conflictSubject: "CLASSIFICATION",
				suggestedValue: "TO_BE",
			}),
			"AS_IS",
		);
		expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Confirm as current" }),
		).not.toBeInTheDocument();
	});
});

describe("OverviewFlagResolution — alternatives (Fizzy #2188)", () => {
	it("accepts the alternative an addition's reviewer chooses, and rejects with reject", async () => {
		renderCard(
			makeRecommendation({
				proposedValue: {
					kind: "ADD_ITEM",
					item: { label: "PostgreSQL", classification: "TO_BE" },
					alternatives: [
						{ value: "MySQL", sourceCategories: ["TRANSCRIPT"] },
					],
				},
			}),
		);

		expect(screen.getByText("Meeting transcript")).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: "Accept “MySQL”" }),
		);
		expect(onDecide).toHaveBeenLastCalledWith({
			decision: "accept",
			editedValue: { field: "text", value: "MySQL" },
		});

		await userEvent.click(screen.getByRole("button", { name: "Reject" }));
		expect(onDecide).toHaveBeenLastCalledWith({ decision: "reject" });
	});

	it("resolves a flag to a value its conflicting sources support", async () => {
		renderCard(
			makeFlag(
				{
					flagType: "CONFLICTING",
					conflictSubject: "HORIZON",
					alternatives: [
						{
							value: "MILESTONE",
							sourceCategories: ["ROADMAP_ITEM"],
						},
					],
				},
				{ section: "goals", targetLabel: "Ship v1" },
			),
		);

		await userEvent.click(
			screen.getByRole("button", { name: "Accept “Milestone-Oriented”" }),
		);
		expect(onDecide).toHaveBeenCalledWith({
			decision: "accept",
			editedValue: { field: "horizon", value: "MILESTONE" },
		});
	});
});
