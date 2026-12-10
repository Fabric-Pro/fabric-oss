import { ORPCError } from "@orpc/client";
import type { FeatureFlagKey } from "@repo/utils/feature-flag-registry";
import { FeatureFlagProvider } from "@saas/shared/components/FeatureFlagProvider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MeetingDigestTab } from "../MeetingDigestTab";

const mocks = vi.hoisted(() => ({
	setParlumeAutoJoin: vi.fn(),
	setConfidential: vi.fn(),
	toastError: vi.fn(),
	audience: vi.fn(),
	autoJoinEnabled: false,
}));

vi.mock("../../hooks/use-meeting-digest", () => ({
	useMeetingDigest: () => ({
		meetings: [],
		configMeetings: [
			{
				linkedMeetingId: "lm-1",
				subject: "Weekly sync",
				includedInDigest: true,
				confidential: false,
				lastMeetingDate: null,
				parlumeAutoJoin: {
					enabled: mocks.autoJoinEnabled,
					mode: "NOTES",
					toolsReadOnly: true,
					suggestionsEnabled: true,
					suggestionAudience: "TEAM",
					enabledBy: null,
					enabledAt: null,
					error: null,
					errorAt: null,
					syncStopped: false,
					lastAttempt: null,
				},
			},
		],
		seriesWithoutTranscripts: [],
		awaitingOccurrences: [],
		isLoading: false,
		isError: false,
		setIncluded: vi.fn(),
		setParlumeAutoJoin: mocks.setParlumeAutoJoin,
		setConfidential: mocks.setConfidential,
		onActionItemToggled: vi.fn(),
		generateSummary: vi.fn(),
		generatingRefs: new Set(),
		summaryErrors: {},
		unlinkMeeting: vi.fn(),
		refreshAfterLink: vi.fn(),
	}),
}));

vi.mock("../../hooks/use-linked-meeting-join-urls", () => ({
	useLinkedMeetingJoinUrls: () => ({ joinUrls: [] }),
}));

vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: vi.fn() }),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			meetingDigest: {
				getMeeting: vi.fn(),
				getPersonalTranscript: vi.fn(),
			},
			parlume: { audience: mocks.audience },
		},
	},
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({ basePath: "/app/example-org" }),
}));

vi.mock("sonner", () => ({
	toast: { error: mocks.toastError, success: vi.fn() },
}));

function renderTab(flags: { parlume: boolean; agenda: boolean }) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>
			<FeatureFlagProvider
				value={
					{
						PERSONAL_MEETINGS: false,
						MEETING_AGENDA: flags.agenda,
						PARLUME_MEETINGS: flags.parlume,
					} as Record<FeatureFlagKey, boolean>
				}
			>
				{children}
			</FeatureFlagProvider>
		</QueryClientProvider>
	);
	return render(
		<MeetingDigestTab projectId="p1" organizationId="o1" canEdit />,
		{ wrapper },
	);
}

async function openConfigure() {
	await userEvent.click(
		screen.getByRole("button", { name: "Configure meetings" }),
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.setParlumeAutoJoin.mockResolvedValue(undefined);
	mocks.setConfidential.mockResolvedValue(undefined);
	mocks.autoJoinEnabled = false;
	mocks.audience.mockResolvedValue({
		complete: true,
		incompleteReason: null,
		restricted: [],
		checked: 3,
	});
});

describe("MeetingDigestTab — Parlume series selection", () => {
	it("offers the switch on each series while both flags are on", async () => {
		renderTab({ parlume: true, agenda: true });
		await openConfigure();

		expect(
			screen.getByRole("switch", {
				name: /Select this series for Parlume/,
			}),
		).not.toBeChecked();
		expect(screen.getByText("No join attempt yet")).toBeInTheDocument();
	});

	it.each([
		{ parlume: false, agenda: true },
		{ parlume: true, agenda: false },
	])("hides the switch when a flag is off (%o)", async (flags) => {
		renderTab(flags);
		await openConfigure();

		expect(screen.getByText("Weekly sync")).toBeInTheDocument();
		expect(
			screen.queryByRole("switch", {
				name: /Select this series for Parlume/,
			}),
		).not.toBeInTheDocument();
	});

	// No mode is sent: the server gives a newly selected series Notes only.
	it("selects the series with the default read-only and suggestion settings, leaving the mode to the server", async () => {
		renderTab({ parlume: true, agenda: true });
		await openConfigure();

		await userEvent.click(
			screen.getByRole("switch", {
				name: /Select this series for Parlume/,
			}),
		);

		await waitFor(() =>
			expect(mocks.setParlumeAutoJoin).toHaveBeenCalledWith("lm-1", {
				enabled: true,
				toolsReadOnly: true,
				suggestionsEnabled: true,
				suggestionAudience: "TEAM",
			}),
		);
		expect(mocks.audience).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "o1",
			linkedMeetingId: "lm-1",
		});
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	it("selects a series with restricted invitees only after the person confirms they understand", async () => {
		mocks.audience.mockResolvedValue({
			complete: true,
			incompleteReason: null,
			restricted: [{ name: "Dev Two", reason: "external" }],
			checked: 3,
		});
		renderTab({ parlume: true, agenda: true });
		await openConfigure();

		await userEvent.click(
			screen.getByRole("switch", {
				name: /Select this series for Parlume/,
			}),
		);
		const dialog = await screen.findByRole("alertdialog");
		expect(within(dialog).getByText("Dev Two")).toBeInTheDocument();
		expect(
			within(dialog).getByText("Outside your organization"),
		).toBeInTheDocument();
		const confirm = within(dialog).getByRole("button", {
			name: "Select this series",
		});
		expect(confirm).toBeDisabled();
		expect(mocks.setParlumeAutoJoin).not.toHaveBeenCalled();

		await userEvent.click(
			within(dialog).getByRole("checkbox", { name: "I understand" }),
		);
		await userEvent.click(confirm);

		await waitFor(() =>
			expect(mocks.setParlumeAutoJoin).toHaveBeenCalledWith(
				"lm-1",
				expect.objectContaining({ enabled: true }),
			),
		);
	});

	it("leaves the series unselected when the person cancels", async () => {
		mocks.audience.mockResolvedValue({
			complete: false,
			incompleteReason: "not_found",
			restricted: [],
			checked: 0,
		});
		renderTab({ parlume: true, agenda: true });
		await openConfigure();

		await userEvent.click(
			screen.getByRole("switch", {
				name: /Select this series for Parlume/,
			}),
		);
		const dialog = await screen.findByRole("alertdialog");
		expect(
			within(dialog).getByText(/could not see who is invited/),
		).toBeInTheDocument();
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Cancel" }),
		);

		await waitFor(() =>
			expect(screen.queryByRole("alertdialog")).toBeNull(),
		);
		expect(mocks.setParlumeAutoJoin).not.toHaveBeenCalled();
	});

	it("does not check again when a selected series is turned off", async () => {
		mocks.autoJoinEnabled = true;
		renderTab({ parlume: true, agenda: true });
		await openConfigure();

		await userEvent.click(
			screen.getByRole("switch", {
				name: /Select this series for Parlume/,
			}),
		);

		await waitFor(() =>
			expect(mocks.setParlumeAutoJoin).toHaveBeenCalledWith(
				"lm-1",
				expect.objectContaining({ enabled: false }),
			),
		);
		expect(mocks.audience).not.toHaveBeenCalled();
	});

	it("shows the server's reason when turning it on is refused", async () => {
		mocks.setParlumeAutoJoin.mockRejectedValue(
			new ORPCError("PRECONDITION_FAILED", {
				message:
					"Connect your Microsoft account in Settings → Integrations first.",
			}),
		);
		renderTab({ parlume: true, agenda: true });
		await openConfigure();

		await userEvent.click(
			screen.getByRole("switch", {
				name: /Select this series for Parlume/,
			}),
		);

		await waitFor(() =>
			expect(mocks.toastError).toHaveBeenCalledWith(
				"Parlume's selection was not changed",
				{
					description:
						"Connect your Microsoft account in Settings → Integrations first.",
				},
			),
		);
	});
});

describe("MeetingDigestTab — Confidential series", () => {
	it.each([
		{ parlume: true, agenda: true },
		{ parlume: false, agenda: false },
	])(
		"offers the switch whatever the Parlume flags (%o) and saves the change",
		async (flags) => {
			renderTab(flags);
			await openConfigure();

			await userEvent.click(
				screen.getByRole("switch", {
					name: /Confidential for Weekly sync/,
				}),
			);

			expect(mocks.setConfidential).toHaveBeenCalledWith("lm-1", true);
		},
	);

	it("says so when the change is refused", async () => {
		mocks.setConfidential.mockRejectedValue(new Error("network"));
		renderTab({ parlume: false, agenda: false });
		await openConfigure();

		await userEvent.click(
			screen.getByRole("switch", {
				name: /Confidential for Weekly sync/,
			}),
		);

		await waitFor(() =>
			expect(mocks.toastError).toHaveBeenCalledWith(
				"The series' confidentiality was not changed",
				{ description: "Please try again." },
			),
		);
	});
});
