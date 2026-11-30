import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
	ParlumeAttendanceSummary,
	ParlumeAutoJoinState,
} from "../../hooks/use-meeting-digest";
import {
	autoJoinFixLink,
	ParlumeAutoJoinControl,
	parlumeAttendanceLine,
} from "../ParlumeAutoJoinControl";

const SETTINGS = "/app/example-org/settings";

// Listen: the cheapest mode that offers the read-only and suggestion choices.
function state(overrides: Partial<ParlumeAutoJoinState> = {}) {
	return {
		enabled: true,
		mode: "LISTEN" as const,
		toolsReadOnly: true,
		suggestionsEnabled: true,
		suggestionAudience: "MEETING" as const,
		enabledBy: { id: "user-1", name: "Dev Example" },
		enabledAt: "2026-10-20T08:00:00.000Z",
		error: null,
		errorAt: null,
		syncStopped: false,
		lastAttempt: null,
		...overrides,
	};
}

function attempt(
	overrides: Partial<ParlumeAttendanceSummary> = {},
): ParlumeAttendanceSummary {
	return {
		sessionId: "session-1",
		trigger: "AUTO",
		status: "ENDED",
		endReason: null,
		occurrenceStart: "2026-11-20T12:00:00.000Z",
		createdAt: "2026-11-20T11:59:00.000Z",
		joinedAt: null,
		...overrides,
	};
}

function renderControl(
	current: ParlumeAutoJoinState | null,
	props: { pending?: boolean; onChange?: ReturnType<typeof vi.fn> } = {},
) {
	const onChange = props.onChange ?? vi.fn();
	render(
		<ParlumeAutoJoinControl
			linkedMeetingId="lm-1"
			subject="Weekly sync"
			state={current}
			settingsBasePath={SETTINGS}
			pending={props.pending ?? false}
			onChange={onChange}
		/>,
	);
	return onChange;
}

const selectSwitch = () =>
	screen.getByRole("switch", { name: /Select this series for Parlume/ });

describe("ParlumeAutoJoinControl", () => {
	it("is a labelled selection switch, off with no choices shown, for a series never set", () => {
		renderControl(null);

		const toggle = screen.getByRole("switch", {
			name: "Select this series for Parlume (Weekly sync)",
		});
		expect(toggle).not.toBeChecked();
		expect(
			screen.queryByText("What Parlume does in the meeting"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByText("What Parlume can change"),
		).not.toBeInTheDocument();
	});

	it("says selecting is not attending, and how to withdraw", () => {
		renderControl(null);

		expect(selectSwitch()).toHaveAccessibleDescription(
			/Selecting it does not mean Parlume attended.*Turn it off to withdraw the selection\./,
		);
	});

	// The server gives a newly selected series Notes only.
	it("is keyboard operable, and selecting sends no mode", async () => {
		const onChange = renderControl(null);

		selectSwitch().focus();
		await userEvent.keyboard(" ");

		expect(onChange).toHaveBeenCalledWith({
			enabled: true,
			toolsReadOnly: true,
			suggestionsEnabled: true,
			suggestionAudience: "TEAM",
		});
	});

	it("shows the join notice Parlume posts, word for word, before anyone selects the series", () => {
		renderControl(null);

		expect(
			screen.getByText(
				"Fabric Parlume (AI assistant) is in this meeting",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"I transcribe the meeting and write notes. I keep transcripts for up to 90 days, and notes until someone deletes them.",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText('To pause me, say or type "Parlume, pause".'),
		).toBeInTheDocument();
	});

	it("shows who selected it and when, and the invite card's choices while selected", () => {
		renderControl(state());

		expect(
			screen.getByText(/Selected by Dev Example on Oct 20, 2026\./),
		).toBeInTheDocument();
		expect(screen.getByRole("radio", { name: "Listen" })).toBeChecked();
		expect(screen.getByRole("radio", { name: "Read-only" })).toBeChecked();
		expect(
			screen.getByRole("radio", { name: "Actions" }),
		).not.toBeChecked();
		expect(screen.getByRole("switch", { name: "label" })).toBeChecked();
	});

	it("offers neither changes nor suggestions for a notes-only series", () => {
		renderControl(state({ mode: "NOTES" }));

		expect(screen.getByRole("radio", { name: "Notes only" })).toBeChecked();
		expect(screen.queryByRole("radio", { name: "Read-only" })).toBeNull();
		expect(screen.queryByRole("switch", { name: "label" })).toBeNull();
		expect(screen.queryByText("Who sees suggestions")).toBeNull();
	});

	it("saves a new operating mode without changing the rest", async () => {
		const onChange = renderControl(state({ mode: "NOTES" }));

		await userEvent.click(screen.getByRole("radio", { name: "Voice" }));

		expect(onChange).toHaveBeenCalledWith({
			enabled: true,
			mode: "VOICE",
			toolsReadOnly: true,
			suggestionsEnabled: true,
			suggestionAudience: "MEETING",
		});
	});

	it("saves read-only or actions without changing the rest, the mode included", async () => {
		const onChange = renderControl(state({ suggestionsEnabled: false }));

		await userEvent.click(screen.getByRole("radio", { name: "Actions" }));

		expect(onChange).toHaveBeenCalledWith({
			enabled: true,
			toolsReadOnly: false,
			suggestionsEnabled: false,
			suggestionAudience: "MEETING",
		});
	});

	it("turns suggestions and recap off", async () => {
		const onChange = renderControl(state({ suggestionAudience: "TEAM" }));

		await userEvent.click(screen.getByRole("switch", { name: "label" }));

		expect(onChange).toHaveBeenCalledWith({
			enabled: true,
			toolsReadOnly: true,
			suggestionsEnabled: false,
			suggestionAudience: "TEAM",
		});
	});

	it("asks who sees suggestions only while they are on", () => {
		renderControl(state({ suggestionsEnabled: false }));

		expect(
			screen.queryByText("Who sees suggestions"),
		).not.toBeInTheDocument();
	});

	it("keeps a series' suggestions for the team without changing the rest", async () => {
		const onChange = renderControl(state());
		expect(
			screen.getByRole("radio", {
				name: "Everyone in the meeting (chat)",
			}),
		).toBeChecked();
		expect(
			screen.getByText(/the recap are posted in the meeting chat/),
		).toBeInTheDocument();
		expect(
			screen.getByText(/external guests included/),
		).toBeInTheDocument();

		await userEvent.click(
			screen.getByRole("radio", {
				name: "Only your team (Parlume page)",
			}),
		);

		expect(onChange).toHaveBeenCalledWith({
			enabled: true,
			toolsReadOnly: true,
			suggestionsEnabled: true,
			suggestionAudience: "TEAM",
		});
	});

	it("disables every control while a change is saving", () => {
		renderControl(state(), { pending: true });

		expect(selectSwitch()).toBeDisabled();
		expect(screen.getByRole("radio", { name: "Voice" })).toBeDisabled();
		expect(screen.getByRole("radio", { name: "Actions" })).toBeDisabled();
	});

	it("cannot be selected for a series whose syncing is stopped, and says why", () => {
		renderControl(state({ enabled: false, syncStopped: true }));

		expect(selectSwitch()).toBeDisabled();
		expect(
			screen.getByText(/Resume syncing in the project's Settings/),
		).toBeInTheDocument();
	});

	it("can still be withdrawn after the series' syncing stopped", async () => {
		const onChange = renderControl(state({ syncStopped: true }));

		await userEvent.click(selectSwitch());

		expect(onChange).toHaveBeenCalledWith(
			expect.objectContaining({ enabled: false }),
		);
	});

	it("says when the selector's account is gone", () => {
		renderControl(state({ enabledBy: null }));

		expect(
			screen.getByText(/no longer has an account/),
		).toBeInTheDocument();
	});

	it("shows the last error with a link to the settings page that fixes it", () => {
		renderControl(
			state({
				error: "Reconnect Microsoft in Settings → Integrations to keep auto-join working.",
			}),
		);

		expect(
			screen.getByText(/Reconnect Microsoft in Settings → Integrations/),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Open Integrations" }),
		).toHaveAttribute(
			"href",
			expect.stringContaining(`${SETTINGS}/integrations`),
		);
	});

	it("never reads a selected series as attended: with no attempt it says so", () => {
		renderControl(state());

		expect(selectSwitch()).toBeChecked();
		expect(
			screen.getByTestId("parlume-auto-join-lm-1-attendance"),
		).toHaveTextContent("No join attempt yet");
	});

	it("shows the last meeting's attendance apart from the selection, even once withdrawn", () => {
		renderControl(
			state({
				enabled: false,
				lastAttempt: attempt({
					joinedAt: "2026-11-20T12:01:00.000Z",
				}),
			}),
		);

		expect(selectSwitch()).not.toBeChecked();
		expect(
			screen.getByTestId("parlume-auto-join-lm-1-attendance"),
		).toHaveTextContent("Last meeting: joined Nov 20, 2026");
	});
});

describe("parlumeAttendanceLine", () => {
	it.each([
		[null, "No join attempt yet"],
		[
			attempt({ joinedAt: "2026-11-20T12:01:00.000Z" }),
			"Last meeting: joined Nov 20, 2026",
		],
		[
			attempt({ endReason: "SELECTION_WITHDRAWN" }),
			"Last meeting: did not join — selection withdrawn before it joined",
		],
		[
			attempt({ status: "FAILED", endReason: "NOT_ADMITTED" }),
			"Last meeting: did not join — not admitted from the lobby",
		],
		[
			attempt({ status: "FAILED", endReason: "START_FAILED" }),
			"Last meeting: did not join — the join request failed",
		],
		[attempt({ status: "JOINING" }), "Last meeting: trying to join"],
	])("says %o as %s", (value, line) => {
		expect(parlumeAttendanceLine(value)).toBe(line);
	});
});

describe("autoJoinFixLink", () => {
	it.each([
		[
			"Add an Attendee API key in Settings → Meeting assistant.",
			"meeting-assistant",
		],
		[
			"Add a key in Settings → AI Providers. ChatGPT plans serve text only.",
			"ai-providers",
		],
		["Reconnect Microsoft in Settings → Integrations.", "integrations"],
	])("points %s at its page", (error, page) => {
		expect(autoJoinFixLink(error, SETTINGS)?.href).toBe(
			`${SETTINGS}/${page}`,
		);
	});

	it("offers no link for an error no setting fixes", () => {
		expect(
			autoJoinFixLink(
				"The person who turned on auto-join can no longer invite Parlume.",
				SETTINGS,
			),
		).toBeNull();
	});
});
