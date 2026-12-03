import en from "@repo/i18n/translations/en.json";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { DuplicateBadge } from "../DuplicateBadge";

vi.mock("next-intl", async (importActual) => importActual());

const diagramTitle = "Render a diagram preview before saving";
const candidates = [
	diagramTitle,
	"Import rich formatting and file attachments from an external work item",
	"Retry a failed import",
	"Preserve image captions",
	"Open an attached file",
	"Retry a failed import",
	"Track the source of imported documents",
].map((title, index) => ({ id: `candidate-${index}`, title }));

describe("DuplicateBadge", () => {
	it.each([
		{ partners: candidates.slice(0, 1), label: "Possible duplicate" },
		{ partners: candidates, label: "7 possible duplicates" },
	])(
		"lists the candidates for $label on focus",
		async ({ partners, label }) => {
			const user = userEvent.setup();
			const onResolve = vi.fn();
			render(
				<NextIntlClientProvider locale="en" messages={en}>
					<DuplicateBadge
						count={partners.length}
						partners={partners}
						onClick={onResolve}
					/>
				</NextIntlClientProvider>,
			);

			const badge = screen.getByRole("button", {
				name: `${label} — review and resolve`,
			});
			await user.tab();
			expect(badge).toHaveFocus();

			expect(await screen.findByRole("tooltip")).toBeInTheDocument();
			expect(
				screen.getByText("Possible duplicates", { exact: true }),
			).toBeVisible();
			const list = screen.getByRole("list");
			expect(
				within(list)
					.getAllByRole("listitem")
					.map((item) => item.textContent),
			).toEqual(partners.map(({ title }) => title));
			expect(badge).toHaveAccessibleDescription(
				[
					"Possible duplicates",
					...partners.map(({ title }) => title),
				].join(". "),
			);

			await user.keyboard("{Escape}");
			expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
			expect(badge).toHaveFocus();

			await user.keyboard("{Enter}");
			expect(onResolve).toHaveBeenCalledOnce();
		},
	);

	it("labels overlap-only candidates as overlapping scope", async () => {
		const user = userEvent.setup();
		render(
			<NextIntlClientProvider locale="en" messages={en}>
				<DuplicateBadge
					count={1}
					partners={candidates.slice(0, 1)}
					variant="overlap"
					onClick={vi.fn()}
				/>
			</NextIntlClientProvider>,
		);

		await user.tab();
		expect(await screen.findByRole("listitem")).toHaveTextContent(
			diagramTitle,
		);
		expect(
			screen.getByText("Overlapping scope", { selector: "p" }),
		).toBeVisible();
	});
});
