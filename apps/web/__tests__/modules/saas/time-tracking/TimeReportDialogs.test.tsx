import { ORPCError } from "@orpc/client";
import de from "@repo/i18n/translations/de.json";
import en from "@repo/i18n/translations/en.json";
import { SavedTimeQueries } from "@saas/time-tracking/components/SavedTimeQueries";
import { TimeAccessDialog } from "@saas/time-tracking/components/TimeAccessDialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

vi.mock("next-intl", async () => vi.importActual("next-intl"));

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	remove: vi.fn(),
	save: vi.fn(),
	access: vi.fn(),
	candidates: vi.fn(),
	decide: vi.fn(),
	revoke: vi.fn(),
}));
vi.mock("@shared/lib/orpc-query-utils", () => {
	function endpoint(path: string, fn: ReturnType<typeof vi.fn>) {
		const queryKey = ({ input }: { input: unknown }) => [
			["timeTracking", path],
			{ input, type: "query" },
		];
		return {
			key: () => [["timeTracking", path]],
			call: fn,
			queryKey,
			queryOptions: ({ input }: { input: unknown }) => ({
				queryKey: queryKey({ input }),
				queryFn: () => fn(input),
			}),
		};
	}
	return {
		orpc: {
			timeTracking: {
				queries: {
					list: endpoint("queries.list", mocks.list),
					save: endpoint("queries.save", mocks.save),
					remove: endpoint("queries.remove", mocks.remove),
				},
				peerAccess: {
					list: endpoint("peerAccess.list", mocks.access),
					candidates: endpoint(
						"peerAccess.candidates",
						mocks.candidates,
					),
					decide: endpoint("peerAccess.decide", mocks.decide),
					revoke: endpoint("peerAccess.revoke", mocks.revoke),
				},
				accessibleReport: endpoint("accessibleReport", vi.fn()),
			},
		},
	};
});
const scope = {
	kind: "project" as const,
	projectId: "p",
	organizationId: "org",
	peerSharing: true,
	actorId: "owner",
	teamReport: false,
	member: true,
};
const filters = {
	scope: "project" as const,
	from: "2026-11-01",
	to: "2026-11-30",
};
const baseQuery = {
	id: "q",
	name: "November time",
	projectId: "p",
	filters,
	isFavorite: false,
	isMine: true,
	visibility: "private",
};
const pending = {
	id: "request",
	ownerId: "owner",
	viewerId: "reader",
	ownerName: "Rae",
	viewerName: "Sam",
	status: "pending",
	allowExport: false,
	fromDate: null,
};
function mount(
	node: ReactNode,
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
	locale: "en" | "de" = "en",
) {
	return render(
		<NextIntlClientProvider
			locale={locale}
			messages={locale === "en" ? en : de}
			timeZone="UTC"
		>
			<QueryClientProvider client={client}>{node}</QueryClientProvider>
		</NextIntlClientProvider>,
	);
}
beforeEach(() => {
	vi.clearAllMocks();
	mocks.list.mockResolvedValue({ queries: [baseQuery], nextCursor: null });
	mocks.save.mockResolvedValue({ id: "q2" });
	mocks.access.mockResolvedValue({
		actorId: "owner",
		requests: [pending],
		nextCursor: null,
	});
	mocks.candidates.mockResolvedValue({ people: [], nextCursor: null });
	mocks.decide.mockResolvedValue({ id: "request" });
});
describe("saved time queries", () => {
	it("runs the stored definition and returns focus to the same report", async () => {
		const run = vi.fn();
		mount(
			<SavedTimeQueries context={scope} filters={filters} onRun={run} />,
		);
		const trigger = screen.getByRole("button");
		await userEvent.click(trigger);
		const dialog = await screen.findByRole("dialog");
		await userEvent.click(await within(dialog).findByText("November time"));
		expect(run).toHaveBeenCalledWith(baseQuery);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(trigger).toHaveFocus();
	});
	it("private, person-specific filters cannot be published to the project", async () => {
		mount(
			<SavedTimeQueries
				context={scope}
				filters={{ ...filters, userIds: ["peer"] }}
				onRun={vi.fn()}
			/>,
		);
		await userEvent.click(screen.getByRole("button"));
		await screen.findByText("November time");
		expect(screen.queryByRole("checkbox")).toBeNull();
		await userEvent.type(screen.getByRole("textbox"), "Peer hours");
		await userEvent.click(
			screen.getByRole("button", {
				name: "Save current filters as a query",
			}),
		);
		expect(mocks.save).toHaveBeenCalledWith({
			organizationId: "org",
			projectId: "p",
			name: "Peer hours",
			visibility: "private",
			filters: { ...filters, userIds: ["peer"] },
		});
	});
	it("does not show cached definitions while the server rechecks access", async () => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		const key = [
			["timeTracking", "queries.list"],
			{ input: { organizationId: "org", projectId: "p" }, type: "query" },
			{ viewer: "owner" },
		];
		client.setQueryData(key, {
			pages: [{ queries: [baseQuery], nextCursor: null }],
			pageParams: [undefined],
		});
		mocks.list.mockReturnValue(new Promise(() => {}));
		mount(
			<SavedTimeQueries
				context={scope}
				filters={filters}
				onRun={vi.fn()}
			/>,
			client,
		);
		await userEvent.click(screen.getByRole("button"));
		await screen.findByText("Loading queries…");
		expect(screen.queryByText("November time")).toBeNull();
	});
});
describe("time access", () => {
	it("defaults approvals to view-only with an explicit start date", async () => {
		mount(<TimeAccessDialog context={scope} />);
		await userEvent.click(screen.getByRole("button"));
		const checkbox = await screen.findByRole("checkbox", {
			name: "Also allow CSV export",
		});
		expect(checkbox).not.toBeChecked();
		const fromDate = (
			screen.getByLabelText(
				"Share entries dated on or after",
			) as HTMLInputElement
		).value;
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		expect(mocks.decide).toHaveBeenCalledWith({
			projectId: "p",
			organizationId: "org",
			id: "request",
			decision: "approve",
			allowExport: false,
			fromDate,
		});
	});
	it("a requester cannot approve their own request", async () => {
		mocks.access.mockResolvedValue({
			actorId: "reader",
			requests: [pending],
			nextCursor: null,
		});
		mount(<TimeAccessDialog context={{ ...scope, actorId: "reader" }} />);
		await userEvent.click(screen.getByRole("button"));
		await screen.findByText("Waiting for approval");
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		await userEvent.click(
			screen.getByRole("button", { name: "Cancel request" }),
		);
		expect(mocks.revoke).toHaveBeenCalledWith({
			organizationId: "org",
			projectId: "p",
			id: "request",
		});
	});
	it.each(["owner", "reader"])(
		"lets %s end an inactive record without disclosing its previous terms",
		async (actor) => {
			mocks.access.mockResolvedValue({
				actorId: actor,
				requests: [
					{
						...pending,
						status: "inactive",
						allowExport: true,
						fromDate: "2026-10-03",
					},
				],
				nextCursor: null,
			});
			mount(<TimeAccessDialog context={{ ...scope, actorId: actor }} />);
			await userEvent.click(screen.getByRole("button"));
			const row = await screen.findByRole("listitem");
			const remove = within(row).getByRole("button", {
				name: "End access",
			});
			expect(remove).toHaveAccessibleDescription(
				actor === "owner" ? "Sam" : "Rae",
			);
			expect(within(row).getAllByRole("button")).toHaveLength(1);
			expect(within(row).queryByRole("checkbox")).toBeNull();
			expect(row).not.toHaveTextContent(
				/2026-10-03|ban|suspend|view only from|csv export from/i,
			);
			expect(row).toHaveTextContent("Sharing is inactive.");
			await userEvent.click(remove);
			expect(mocks.revoke).toHaveBeenCalledWith({
				organizationId: "org",
				projectId: "p",
				id: "request",
			});
		},
	);

	it("keeps the pending request and teammate connected in German", async () => {
		mount(<TimeAccessDialog context={scope} />, undefined, "de");
		await userEvent.click(screen.getByRole("button"));
		const checkbox = await screen.findByRole("checkbox");
		expect(checkbox).toHaveAccessibleDescription(
			"Sam möchte deine Projektzeiten einsehen",
		);
	});
	it("does not query or show candidate names after access is denied", async () => {
		mocks.access.mockRejectedValue(new Error("Forbidden"));
		mount(<TimeAccessDialog context={scope} />);
		await userEvent.click(screen.getByRole("button"));
		await screen.findByRole("alert");
		expect(mocks.candidates).not.toHaveBeenCalled();
		expect(screen.queryByRole("combobox")).toBeNull();
	});
});

describe("dialog accessibility", () => {
	it.each(["saved", "access"])(
		"checks the %s portal for accessibility rule violations",
		async (kind) => {
			mount(
				kind === "saved" ? (
					<SavedTimeQueries
						context={scope}
						filters={filters}
						onRun={vi.fn()}
					/>
				) : (
					<TimeAccessDialog context={scope} />
				),
			);
			await userEvent.click(screen.getByRole("button"));
			const dialog = await screen.findByRole("dialog");
			await within(dialog).findByRole("button", {
				name: kind === "saved" ? "Run November time" : "Approve",
			});
			// JSDOM has no visual layout; the browser pass covers contrast and viewport fit.
			const report = await axe(dialog, {
				rules: { "color-contrast": { enabled: false } },
			});
			expect(report.violations.map(({ id }) => id)).toEqual([]);
		},
	);
	it("opens deletion on the safe choice and restores focus on Escape", async () => {
		const user = userEvent.setup();
		mount(
			<SavedTimeQueries
				context={scope}
				filters={filters}
				onRun={vi.fn()}
			/>,
		);
		await user.tab();
		await user.keyboard("{Enter}");
		const trigger = await screen.findByRole("button", {
			name: "Delete November time",
		});
		trigger.focus();
		await user.keyboard("{Enter}");
		const confirmation = await screen.findByRole("alertdialog");
		expect(
			within(confirmation).getByRole("button", { name: "Cancel" }),
		).toHaveFocus();
		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByRole("alertdialog")).toBeNull(),
		);
		expect(trigger).toHaveFocus();
	});

	it("keeps focus in the active group after the focused row is removed", async () => {
		const user = userEvent.setup();
		mocks.list
			.mockResolvedValueOnce({ queries: [baseQuery], nextCursor: null })
			.mockResolvedValue({ queries: [], nextCursor: null });
		mocks.remove.mockResolvedValue({ id: "q" });
		mount(
			<SavedTimeQueries
				context={scope}
				filters={filters}
				onRun={vi.fn()}
			/>,
		);
		await user.click(screen.getByRole("button"));
		await user.click(
			await screen.findByRole("button", { name: "Delete November time" }),
		);
		await user.tab();
		expect(
			screen.getByRole("button", { name: "Confirm deletion" }),
		).toHaveFocus();
		await user.keyboard("{Enter}");
		expect(mocks.remove).toHaveBeenCalledWith({
			organizationId: "org",
			id: "q",
		});
		await screen.findByText("No queries here yet.");
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "My queries" }),
			).toHaveFocus(),
		);
	});

	it("associates a duplicate-name error with the field until it is edited", async () => {
		const user = userEvent.setup();
		mocks.save.mockRejectedValueOnce(new ORPCError("CONFLICT"));
		mount(
			<SavedTimeQueries
				context={scope}
				filters={filters}
				onRun={vi.fn()}
			/>,
		);
		await user.click(screen.getByRole("button"));
		const input = await screen.findByRole("textbox", {
			name: "Query name",
		});
		await user.type(input, "November time{Enter}");
		await screen.findByRole("alert");
		expect(input).toBeInvalid();
		expect(input).toHaveAccessibleDescription(
			"A query with that name already exists here.",
		);
		await user.type(input, " 2");
		expect(input).not.toBeInvalid();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("announces a completed member search with no eligible results", async () => {
		const user = userEvent.setup();
		mount(<TimeAccessDialog context={scope} />);
		await user.click(screen.getByRole("button"));
		await user.type(
			await screen.findByRole("textbox", {
				name: "Find a project member",
			}),
			"nobody",
		);
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent(
				"No eligible members on this page.",
			),
		);
		expect(screen.getByRole("combobox")).toBeDisabled();
	});

	it("associates a pending decision with the member whose request it changes", async () => {
		mount(<TimeAccessDialog context={scope} />);
		await userEvent.click(screen.getByRole("button"));
		const approve = await screen.findByRole("button", { name: "Approve" });
		expect(approve).toHaveAccessibleDescription(
			"Sam requested access to your project time",
		);
		expect(
			screen.getByRole("checkbox", { name: "Also allow CSV export" }),
		).toHaveAccessibleDescription(
			"Sam requested access to your project time",
		);
	});
});
