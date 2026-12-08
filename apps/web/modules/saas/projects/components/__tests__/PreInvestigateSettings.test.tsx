/**
 * The pre-investigation threshold card: the switch turns the automatic run
 * off and keeps the score, a new score is saved on blur, and a value out of
 * range is refused.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockUpdate } = vi.hoisted(() => ({ mockUpdate: vi.fn() }));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { update: mockUpdate } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PreInvestigateSettings } from "../PreInvestigateSettings";

function renderCard(threshold?: number, auto?: boolean) {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<PreInvestigateSettings
				projectId="p1"
				organizationId="org-1"
				project={{
					preInvestigateThreshold: threshold,
					preInvestigateAuto: auto,
				}}
				canEdit
			/>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mockUpdate.mockResolvedValue({});
});

describe("PreInvestigateSettings", () => {
	it("starts at 80 and saves a new score on blur", async () => {
		renderCard();
		const input = screen.getByLabelText("From a score of");
		expect(input).toHaveValue(80);

		fireEvent.change(input, { target: { value: "65" } });
		fireEvent.blur(input);

		await vi.waitFor(() =>
			expect(mockUpdate).toHaveBeenCalledWith({
				id: "p1",
				organizationId: "org-1",
				preInvestigateThreshold: 65,
			}),
		);
	});

	const toggle = () =>
		fireEvent.click(
			screen.getByRole("switch", {
				name: "Pre-investigate proposed items automatically",
			}),
		);

	it("turns the automatic run off with the switch and keeps the score", async () => {
		renderCard(65);

		toggle();

		await vi.waitFor(() =>
			expect(mockUpdate).toHaveBeenCalledWith({
				id: "p1",
				organizationId: "org-1",
				preInvestigateAuto: false,
			}),
		);
	});

	it("turns it on again without touching the score", async () => {
		renderCard(65, false);
		expect(screen.queryByLabelText("From a score of")).toBeNull();

		toggle();

		await vi.waitFor(() =>
			expect(mockUpdate).toHaveBeenCalledWith({
				id: "p1",
				organizationId: "org-1",
				preInvestigateAuto: true,
			}),
		);
	});

	it("reads an older 101 as off and turns it on with the default score", async () => {
		renderCard(101);
		expect(screen.queryByLabelText("From a score of")).toBeNull();

		toggle();

		await vi.waitFor(() =>
			expect(mockUpdate).toHaveBeenCalledWith(
				expect.objectContaining({
					preInvestigateAuto: true,
					preInvestigateThreshold: 80,
				}),
			),
		);
	});

	it("refuses a score out of range", () => {
		renderCard(80);
		const input = screen.getByLabelText("From a score of");
		fireEvent.change(input, { target: { value: "140" } });
		fireEvent.blur(input);
		expect(mockUpdate).not.toHaveBeenCalled();
	});
});
