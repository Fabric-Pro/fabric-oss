/**
 * Resolving a Stale or Conflicting flag, and choosing among an addition's
 * alternatives (Fizzy #2188): each control maps to exactly one decision, and
 * an edit sends the field the flag puts in question.
 *
 * Copy resolves against the real `en.json`, so a missing key fails here.
 */

import type { OverviewRecommendationView } from "@repo/api/modules/projects/lib/overview/view-schema";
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

function renderCard(recommendation: OverviewRecommendationView) {
	return render(
		<OverviewRecommendationCard
			recommendation={recommendation}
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
