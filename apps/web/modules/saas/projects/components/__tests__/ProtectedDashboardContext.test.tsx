/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ status: vi.fn(), draft: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			contexts: { dashboardStatus: m.status, dashboardDraft: m.draft },
		},
	},
}));

import { ProtectedDashboardContext } from "../ProtectedDashboardContext";

function show() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const view = render(
		<QueryClientProvider client={client}>
			<ProtectedDashboardContext
				projectId="example-project"
				organizationId="example-org"
				userId="example-user"
			/>
		</QueryClientProvider>,
	);
	return { ...view, client };
}

beforeEach(() => {
	vi.resetAllMocks();
	m.status.mockResolvedValue({ status: "available" });
	m.draft.mockResolvedValue({
		status: "ready",
		asOf: "2026-11-29T12:00:00.000Z",
		draft: "42 views in the last 24 hours.",
	});
});
afterEach(cleanup);

describe("Protected dashboard context", () => {
	it("keeps the pilot hidden when it is disabled", async () => {
		m.status.mockResolvedValue({ status: "disabled" });
		const { container } = show();
		await waitFor(() => expect(m.status).toHaveBeenCalled());
		expect(container.textContent).toBe("");
		expect(m.draft).not.toHaveBeenCalled();
	});

	it("shows an on-demand private draft and permits dismissal", async () => {
		show();
		fireEvent.click(
			await screen.findByRole("button", { name: "Draft summary" }),
		);
		expect(
			await screen.findByText("42 views in the last 24 hours."),
		).toBeTruthy();
		expect(m.draft).toHaveBeenCalledWith({
			projectId: "example-project",
			organizationId: "example-org",
		});
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByText("42 views in the last 24 hours.")).toBeNull();
	});

	it("removes the old draft when a subsequent request fails", async () => {
		show();
		fireEvent.click(
			await screen.findByRole("button", { name: "Draft summary" }),
		);
		await screen.findByText("42 views in the last 24 hours.");
		m.draft.mockRejectedValue(new Error("private upstream details"));
		fireEvent.click(screen.getByRole("button", { name: "Draft summary" }));
		expect(screen.queryByText("42 views in the last 24 hours.")).toBeNull();
		expect(
			await screen.findByText(
				"The dashboard source or draft is unavailable. You can try again.",
			),
		).toBeTruthy();
		expect(screen.queryByText("private upstream details")).toBeNull();
	});

	it.each([
		{
			kind: "report",
			button: "Draft report",
			label: "Private report draft",
		},
		{
			kind: "requirements",
			button: "Draft requirements",
			label: "Proposed requirements draft",
		},
	])(
		"previews a private $kind with its timestamp and dismissal",
		async ({ kind, button, label }) => {
			const { container } = show();
			fireEvent.click(
				await screen.findByRole("button", { name: button }),
			);
			await screen.findByText("42 views in the last 24 hours.");
			expect(screen.getByText(label)).toBeTruthy();
			expect(container.querySelector("time")?.dateTime).toBe(
				"2026-11-29T12:00:00.000Z",
			);
			expect(m.draft).toHaveBeenCalledWith({
				projectId: "example-project",
				organizationId: "example-org",
				kind,
			});
			fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
			expect(screen.queryByText(label)).toBeNull();
			expect(container.querySelector("time")).toBeNull();
		},
	);

	it("clears a report while requesting proposed requirements and blocks duplicate requests", async () => {
		const { container } = show();
		fireEvent.click(
			await screen.findByRole("button", { name: "Draft report" }),
		);
		await screen.findByText("Private report draft");
		let complete = () => {
			throw new Error("The draft request has not started.");
		};
		m.draft.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					complete = () =>
						resolve({
							status: "ready",
							asOf: "2026-11-29T12:01:00.000Z",
							draft: "Proposed requirement with an acceptance check.",
						});
				}),
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Draft requirements" }),
		);
		expect(screen.queryByText("Private report draft")).toBeNull();
		expect(screen.queryByText("42 views in the last 24 hours.")).toBeNull();
		expect(container.querySelector("time")).toBeNull();
		expect(screen.getByRole("status").getAttribute("aria-busy")).toBe(
			"true",
		);
		for (const name of [
			"Draft summary",
			"Draft report",
			"Draft requirements",
		]) {
			expect(
				screen.getByRole("button", { name }).hasAttribute("disabled"),
			).toBe(true);
		}
		await act(async () => complete());
		await screen.findByText("Proposed requirements draft");
		expect(
			screen.getByText("Proposed requirement with an acceptance check."),
		).toBeTruthy();
		expect(container.querySelector("time")?.dateTime).toBe(
			"2026-11-29T12:01:00.000Z",
		);
		expect(m.draft).toHaveBeenCalledTimes(2);
	});

	it.each(["Draft report", "Draft requirements"])(
		"drops an in-flight %s after access is revoked",
		async (button) => {
			let complete = () => {
				throw new Error("The draft request has not started.");
			};
			m.draft.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						complete = () =>
							resolve({
								status: "ready",
								asOf: "2026-11-29T12:00:00.000Z",
								draft: "A late private draft.",
							});
					}),
			);
			const { container, client } = show();
			fireEvent.click(
				await screen.findByRole("button", { name: button }),
			);
			m.status.mockResolvedValue({ status: "reconnect" });
			await act(async () => {
				await client.invalidateQueries({
					queryKey: ["protected-dashboard"],
				});
				complete();
			});
			expect(
				await screen.findByText(
					"Ask the pilot operator to reconnect your dashboard credential through the Credential Manager API.",
				),
			).toBeTruthy();
			expect(screen.queryByText("A late private draft.")).toBeNull();
			expect(container.querySelector("time")).toBeNull();
			expect(
				screen.queryByRole("button", { name: "Dismiss" }),
			).toBeNull();
		},
	);

	it.each(["Draft report", "Draft requirements"])(
		"clears a %s preview when access is revoked and reconnects on retry",
		async (button) => {
			const { container, client } = show();
			fireEvent.click(
				await screen.findByRole("button", { name: button }),
			);
			await screen.findByText("42 views in the last 24 hours.");
			m.status.mockResolvedValue({ status: "reconnect" });
			await act(async () => {
				await client.invalidateQueries({
					queryKey: ["protected-dashboard"],
				});
			});
			expect(
				await screen.findByText(
					"Ask the pilot operator to reconnect your dashboard credential through the Credential Manager API.",
				),
			).toBeTruthy();
			expect(
				screen.queryByText("42 views in the last 24 hours."),
			).toBeNull();
			expect(container.querySelector("time")).toBeNull();
			m.status.mockResolvedValue({ status: "available" });
			fireEvent.click(screen.getByRole("button", { name: button }));
			await screen.findByText("42 views in the last 24 hours.");
			expect(m.draft).toHaveBeenCalledTimes(2);
		},
	);

	it("replaces a draft with the visible reauthentication state", async () => {
		const { client } = show();
		fireEvent.click(
			await screen.findByRole("button", { name: "Draft summary" }),
		);
		await screen.findByText("42 views in the last 24 hours.");
		m.status.mockResolvedValue({ status: "reconnect" });
		await act(async () => {
			await client.invalidateQueries({
				queryKey: ["protected-dashboard"],
			});
		});
		expect(
			await screen.findByText(
				"Ask the pilot operator to reconnect your dashboard credential through the Credential Manager API.",
			),
		).toBeTruthy();
		expect(screen.queryByText("42 views in the last 24 hours.")).toBeNull();
	});

	it("rechecks a rotated credential and drafts without a window refocus", async () => {
		m.status.mockResolvedValue({ status: "reconnect" });
		show();
		const retry = await screen.findByRole("button", {
			name: "Draft summary",
		});
		m.status.mockResolvedValue({ status: "available" });
		fireEvent.click(retry);
		expect(
			await screen.findByText("42 views in the last 24 hours."),
		).toBeTruthy();
		expect(m.status).toHaveBeenCalledTimes(2);
		expect(m.draft).toHaveBeenCalledOnce();
	});

	it.each(["reconnect", "disabled"])(
		"withholds a draft when the retry metadata stays %s",
		async (status) => {
			m.status.mockResolvedValue({ status: "reconnect" });
			show();
			const retry = await screen.findByRole("button", {
				name: "Draft summary",
			});
			m.status.mockResolvedValue({ status });
			await act(async () => {
				fireEvent.click(retry);
			});
			expect(m.status).toHaveBeenCalledTimes(2);
			expect(m.draft).not.toHaveBeenCalled();
			expect(
				screen.queryByText("42 views in the last 24 hours."),
			).toBeNull();
		},
	);

	it("keeps an in-flight draft through an available metadata refetch", async () => {
		let complete: () => void = () => {
			throw new Error("The draft request has not started.");
		};
		m.draft.mockImplementation(
			() =>
				new Promise((resolve) => {
					complete = () =>
						resolve({
							status: "ready",
							asOf: "2026-11-29T12:00:00.000Z",
							draft: "42 views in the last 24 hours.",
						});
				}),
		);
		const { client } = show();
		fireEvent.click(
			await screen.findByRole("button", { name: "Draft summary" }),
		);
		await act(async () => {
			await client.invalidateQueries({
				queryKey: ["protected-dashboard"],
			});
			complete();
		});
		expect(
			await screen.findByText("42 views in the last 24 hours."),
		).toBeTruthy();
		expect(m.draft).toHaveBeenCalledOnce();
	});

	it.each([
		{
			status: "reconnect",
			message:
				"Ask the pilot operator to reconnect your dashboard credential through the Credential Manager API.",
		},
		{
			status: "access_removed",
			message:
				"Dashboard access was removed. Ask the source owner to restore your dataset access.",
		},
	])(
		"preserves provider $status after a metadata-only refetch",
		async ({ status, message }) => {
			m.draft.mockResolvedValue({ status });
			const { client } = show();
			fireEvent.click(
				await screen.findByRole("button", { name: "Draft summary" }),
			);
			await screen.findByText(message);
			await act(async () => {
				await client.invalidateQueries({
					queryKey: ["protected-dashboard"],
				});
			});
			expect(screen.getByText(message)).toBeTruthy();
			expect(m.status).toHaveBeenCalledTimes(2);
			expect(
				screen.queryByRole("button", { name: "Dismiss" }),
			).toBeNull();
			m.draft.mockResolvedValue({ status: "empty" });
			fireEvent.click(
				screen.getByRole("button", { name: "Draft summary" }),
			);
			expect(
				await screen.findByText(
					"The dashboard has no data for the last 24 hours.",
				),
			).toBeTruthy();
			expect(screen.queryByText(message)).toBeNull();
		},
	);
});
