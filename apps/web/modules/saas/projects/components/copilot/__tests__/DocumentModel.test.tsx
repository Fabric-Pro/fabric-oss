// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DocumentModel, DocumentModelContext } from "../DocumentModel";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: query }));
vi.mock("@shared/lib/orpc-client", () => ({ orpcClient: {} }));
vi.mock("next-intl", () => ({
	useTranslations: () => (k: string, values?: { name: string }) =>
		values?.name ?? k,
}));
afterEach(cleanup);
const choose = vi.fn();
const control = (value = "", disabled = false) => (
	<DocumentModelContext.Provider
		value={{
			organizationId: "one",
			sessionUserId: "viewer",
			value,
			choose,
		}}
	>
		<DocumentModel disabled={disabled} />
	</DocumentModelContext.Provider>
);
it("labels a fixed model on first open, hides unrelated catalog entries and supports local selection", () => {
	query.mockReturnValue({
		data: {
			defaultProvider: "CUSTOM",
			configuredProviders: [
				{
					provider: "CUSTOM",
					hasFixedModel: true,
					fixedModelLabel: "Qwen",
				},
			],
			models: [{ displayName: "Unrelated" }],
			ollamaServers: [
				{
					name: "Studio",
					online: true,
					models: [{ id: "local", tag: "example" }],
				},
			],
		},
	});
	const view = render(control());
	const select = screen.getByRole("combobox", {
		name: "documentModel",
	}) as HTMLSelectElement;
	expect(select.selectedOptions[0].text).toBe("Qwen");
	expect(screen.queryByText("Unrelated")).toBeNull();
	fireEvent.change(select, { target: { value: "local" } });
	expect(choose).toHaveBeenCalledWith("local");
	view.rerender(control("local", true));
	expect(select.disabled).toBe(true);
	expect(select.selectedOptions[0].text).toBe("Studio · example");
});
it("keeps the default visible and marks stale hosted picks", () => {
	query.mockReturnValue({
		data: {
			taskModelLabel: "Configured",
			models: [{ canonicalName: "other", displayName: "Other" }],
			configuredProviders: [],
		},
	});
	render(control("removed"));
	expect(screen.getByText("Configured")).toBeTruthy();
	expect(
		(screen.getByRole("combobox") as HTMLSelectElement).selectedOptions[0]
			.text,
	).toBe("modelUnavailable");
});

it.each([
	[{ chatgptPlan: { spent: {}, models: [], model: "" } }, "modelUnavailable"],
	[{ usingPersonalFallback: true }, "personalModel"],
] as const)(
	"labels unavailable routes and hides unrelated choices %o",
	(extra, label) => {
		query.mockReturnValue({
			data: {
				configuredProviders: [],
				models: [{ canonicalName: "x", displayName: "Unrelated" }],
				...extra,
			},
		});
		render(control());
		expect(screen.getByRole("option").textContent).toBe(label);
		expect(query.mock.calls.at(-1)?.[0].queryKey).toContain("viewer");
	},
);
