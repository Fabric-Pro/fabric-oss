import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { ParlumePage } from "../ParlumePage";
import { PROJECT_BASE_PATH, SETTINGS_BASE_PATH } from "./fixtures";

const mocks = vi.hoisted(() => ({
	listAgents: vi.fn(),
	listSessions: vi.fn(),
	audience: vi.fn(),
	start: vi.fn(),
	stop: vi.fn(),
	history: vi.fn(),
	usage: vi.fn(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { parlume: mocks } },
}));

const meetingUrl = "https://teams.microsoft.com/l/meetup-join/example";
const builtIn = {
	kind: "FABRIC_AGENT",
	label: "Fabric Agent — this project",
	description: "Uses this project's current knowledge and behavior.",
	agentInstanceSId: null,
	version: null,
};
const custom = {
	kind: "TEMPLATE_INSTANCE",
	label: "Example release assistant",
	description: null,
	agentInstanceSId: "agent-stable-1",
	version: 3,
};

beforeAll(() => {
	// Radix Select and Tooltip lean on pointer capture, which jsdom lacks.
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.setPointerCapture ??= () => undefined;
	Element.prototype.releasePointerCapture ??= () => undefined;
});

beforeEach(() => {
	vi.resetAllMocks();
	mocks.listAgents.mockResolvedValue({
		agents: [builtIn, custom],
		operatorReady: true,
	});
	mocks.listSessions.mockResolvedValue({
		sessions: [],
		total: 0,
		nextCursor: null,
	});
	mocks.history.mockResolvedValue({ items: [], total: 0, nextCursor: null });
	mocks.usage.mockResolvedValue({
		totalCostMicroUsd: 0,
		calls: 0,
		sessions: [],
	});
	// Everyone the meeting invites can see the project: no dialog.
	mocks.audience.mockResolvedValue({
		complete: true,
		incompleteReason: null,
		restricted: [],
		checked: 2,
	});
	mocks.start.mockResolvedValue({});
	mocks.stop.mockResolvedValue({});
});
afterEach(cleanup);

function showPage(canEdit = true, organizationId?: string) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: 0 } },
	});
	render(
		<QueryClientProvider client={client}>
			<ParlumePage
				projectId="example-project"
				organizationId={organizationId}
				projectBasePath={PROJECT_BASE_PATH}
				settingsBasePath={SETTINGS_BASE_PATH}
				canEdit={canEdit}
			/>
		</QueryClientProvider>,
	);
}

const linkField = () => screen.getByLabelText("Teams meeting link");
const inviteButton = () =>
	screen.getByRole("button", { name: "Invite Parlume" });

async function readyToInvite() {
	await screen.findByRole("combobox", { name: "Agent" });
	fireEvent.change(linkField(), { target: { value: `  ${meetingUrl}  ` } });
}

/** Listen: the cheapest mode that answers, so it offers changes and suggestions. */
const chooseListen = () =>
	fireEvent.click(screen.getByRole("radio", { name: "Listen" }));

describe("ParlumePage header", () => {
	it("opens with the editorial label, the page title and what Parlume is", async () => {
		showPage();
		expect(
			await screen.findByText("Voice agent · Microsoft Teams"),
		).toHaveClass("app-editorial-label");
		expect(
			screen.getByRole("heading", { level: 1, name: "Fabric Parlume" }),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"Your project's voice agent for Microsoft Teams meetings.",
			),
		).toBeInTheDocument();
	});
});

describe("ParlumePage invitation", () => {
	it("invites to take notes only by default, read-only and without suggestions, and trims the link", async () => {
		showPage();
		await readyToInvite();
		fireEvent.click(inviteButton());
		await waitFor(() =>
			expect(mocks.start).toHaveBeenCalledWith({
				projectId: "example-project",
				agentKind: "FABRIC_AGENT",
				meetingUrl,
				mode: "NOTES",
				toolsReadOnly: true,
				suggestionsEnabled: false,
				suggestionAudience: "TEAM",
			}),
		);
	});

	it("offers the three operating modes, notes only first and chosen, and sends the one picked", async () => {
		showPage();
		await readyToInvite();
		const notes = screen.getByRole("radio", { name: "Notes only" });
		expect(notes).toBeChecked();
		expect(screen.getByRole("radio", { name: "Listen" })).not.toBeChecked();
		expect(screen.getByRole("radio", { name: "Voice" })).not.toBeChecked();
		expect(
			screen.getByText(
				"Joins, transcribes and writes notes. Never answers or speaks.",
			),
		).toBeInTheDocument();

		fireEvent.click(screen.getByRole("radio", { name: "Voice" }));
		fireEvent.click(inviteButton());

		await waitFor(() =>
			expect(mocks.start).toHaveBeenCalledWith(
				expect.objectContaining({ mode: "VOICE" }),
			),
		);
	});

	it("offers neither changes nor suggestions for notes only, and both for listen", async () => {
		showPage();
		await readyToInvite();
		expect(screen.queryByRole("radio", { name: "Read-only" })).toBeNull();
		expect(screen.queryByRole("switch", { name: "label" })).toBeNull();

		chooseListen();

		expect(
			screen.getByRole("radio", { name: "Read-only" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("switch", { name: "label" }),
		).toBeInTheDocument();
		expect(screen.getByText("What Parlume can change")).toBeInTheDocument();
	});

	it("enables Invite as soon as there is a meeting link, with no acknowledgement to tick", async () => {
		showPage();
		await screen.findByRole("combobox", { name: "Agent" });
		expect(inviteButton()).toBeDisabled();
		expect(inviteButton()).toHaveAccessibleDescription(
			"Paste a Teams meeting link first",
		);

		fireEvent.change(linkField(), { target: { value: meetingUrl } });

		expect(inviteButton()).toBeEnabled();
		expect(screen.queryByRole("checkbox")).toBeNull();
		expect(
			screen.getByText(/Parlume records and transcribes the meeting/),
		).toBeInTheDocument();
	});

	it("links the recording notice to the in-the-meeting card", async () => {
		showPage();
		const link = await screen.findByRole("link", {
			name: "What Parlume does in a meeting",
		});
		expect(link).toHaveAttribute("href", "#pr-how");
		expect(document.getElementById("pr-how")).toHaveTextContent(
			"In the meeting",
		);
	});

	it("guides the link field from empty to valid or invalid", async () => {
		showPage();
		await screen.findByRole("combobox", { name: "Agent" });
		expect(
			screen.getByText(/Copy the join link from the meeting invite/),
		).toBeInTheDocument();
		expect(inviteButton()).toBeDisabled();
		expect(inviteButton()).toHaveAccessibleDescription(
			"Paste a Teams meeting link first",
		);

		fireEvent.change(linkField(), {
			target: { value: "https://example.com/meeting" },
		});
		expect(
			screen.getByText("This doesn't look like a Teams meeting link."),
		).toHaveAttribute("role", "alert");
		expect(linkField()).toBeInvalid();
		expect(inviteButton()).toBeDisabled();

		fireEvent.change(linkField(), { target: { value: meetingUrl } });
		expect(
			screen.getByText("Teams meeting link", { selector: "p" }),
		).toBeInTheDocument();
		expect(
			screen.queryByText("This doesn't look like a Teams meeting link."),
		).not.toBeInTheDocument();
		expect(linkField()).toBeValid();
	});

	it("accepts a Teams link from another Microsoft cloud", async () => {
		showPage();
		await screen.findByRole("combobox", { name: "Agent" });
		fireEvent.change(linkField(), {
			target: {
				value: "https://teams.microsoft.us/l/meetup-join/example",
			},
		});
		expect(
			screen.getByText("Teams meeting link", { selector: "p" }),
		).toBeInTheDocument();
	});

	it("offers read-only or actions as radios and sends the chosen one", async () => {
		showPage();
		await readyToInvite();
		chooseListen();
		const readOnly = screen.getByRole("radio", { name: "Read-only" });
		const actions = screen.getByRole("radio", { name: "Actions" });
		expect(readOnly).toBeChecked();
		expect(actions).not.toBeChecked();
		expect(
			screen.getByText(
				"Proposes the changes attendees ask for. Nothing changes until a project member confirms it in Fabric.",
			),
		).toBeInTheDocument();
		expect(screen.queryByText(/as soon as they ask/i)).toBeNull();

		fireEvent.click(actions);
		expect(actions).toBeChecked();
		expect(readOnly).not.toBeChecked();
		fireEvent.click(inviteButton());

		await waitFor(() =>
			expect(mocks.start).toHaveBeenCalledWith(
				expect.objectContaining({ toolsReadOnly: false }),
			),
		);
	});

	it("picks a custom agent from the list and sends its stable reference", async () => {
		const user = userEvent.setup();
		showPage();
		const picker = await screen.findByRole("combobox", { name: "Agent" });
		expect(picker).toHaveTextContent("Fabric Agent — this project");
		expect(picker).toHaveTextContent("Built-in");

		await user.click(picker);
		const option = await screen.findByRole("option", {
			name: /Example release assistant/,
		});
		expect(option).toHaveTextContent("v3");
		expect(option).toHaveTextContent("Custom agent bound to this project.");
		await user.click(option);

		expect(picker).toHaveTextContent("Example release assistant");
		expect(picker).toHaveTextContent("v3");
		fireEvent.change(linkField(), { target: { value: meetingUrl } });
		fireEvent.click(inviteButton());
		await waitFor(() =>
			expect(mocks.start).toHaveBeenCalledWith({
				projectId: "example-project",
				agentKind: "TEMPLATE_INSTANCE",
				agentInstanceSId: "agent-stable-1",
				meetingUrl,
				mode: "NOTES",
				toolsReadOnly: true,
				suggestionsEnabled: false,
				suggestionAudience: "TEAM",
			}),
		);
	});

	function notReady(
		overrides: Partial<{
			meetingBot: boolean;
			webhookSigned: boolean;
			voice: boolean;
			platform: boolean;
			canConfigure: boolean;
		}> = {},
	) {
		const ready = {
			meetingBot: true,
			webhookSigned: true,
			voice: true,
			platform: true,
			canConfigure: true,
			...overrides,
		};
		mocks.listAgents.mockResolvedValue({
			agents: [builtIn],
			operatorReady: ready.meetingBot && ready.voice && ready.platform,
			readiness: {
				meetingBot: {
					ready: ready.meetingBot,
					source: ready.meetingBot ? "organization" : null,
					webhookSigned: ready.meetingBot && ready.webhookSigned,
				},
				voice: {
					ready: ready.voice,
					engine: ready.voice ? "realtime" : null,
				},
				platform: { ready: ready.platform },
				canConfigure: ready.canConfigure,
			},
		});
	}

	it("lists each missing setup item with a link to fix it and back, and disables invitations", async () => {
		notReady({ meetingBot: false, voice: false, platform: false });
		showPage();

		await screen.findByText("Parlume is not ready to join meetings yet.");
		fireEvent.click(screen.getByRole("radio", { name: "Voice" }));
		const checklist = screen
			.getByText("Parlume is not ready to join meetings yet.")
			.closest("[role='alert']") as HTMLElement;
		expect(
			within(checklist).getByRole("link", {
				name: "Set up the meeting bot",
			}),
		).toHaveAttribute(
			"href",
			"/app/example-org/settings/meeting-assistant?returnTo=%2F",
		);
		expect(
			within(checklist).getByRole("link", { name: "Add an AI provider" }),
		).toHaveAttribute(
			"href",
			"/app/example-org/settings/ai-providers?returnTo=%2F",
		);
		expect(
			within(checklist).getByTestId("parlume-missing-platform"),
		).toHaveTextContent("Contact the Fabric operator");
		fireEvent.change(linkField(), { target: { value: meetingUrl } });
		expect(inviteButton()).toBeDisabled();
	});

	it("names only what is missing", async () => {
		notReady({ voice: false });
		showPage();
		await screen.findByRole("combobox", { name: "Agent" });
		fireEvent.click(screen.getByRole("radio", { name: "Voice" }));

		await screen.findByTestId("parlume-missing-voice");
		expect(
			screen.queryByTestId("parlume-missing-meeting-bot"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("parlume-missing-platform"),
		).not.toBeInTheDocument();
	});

	// Transcription is the bridge's own: only a mode that speaks needs a voice.
	it("asks for a voice provider only for Voice, and invites in Notes only without one", async () => {
		notReady({ voice: false });
		showPage();
		await readyToInvite();

		expect(
			screen.queryByTestId("parlume-missing-voice"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByText("Parlume is not ready to join meetings yet."),
		).not.toBeInTheDocument();
		expect(inviteButton()).toBeEnabled();

		fireEvent.click(screen.getByRole("radio", { name: "Voice" }));

		const item = screen.getByTestId("parlume-missing-voice");
		expect(item).toHaveTextContent(
			"Voice mode needs an AI provider that can speak",
		);
		expect(
			within(item).getByRole("link", { name: "Add an AI provider" }),
		).toHaveAttribute(
			"href",
			"/app/example-org/settings/ai-providers?returnTo=%2F",
		);
		expect(inviteButton()).toBeDisabled();
	});

	it("advises on a missing webhook secret without blocking invitations", async () => {
		notReady({ webhookSigned: false });
		showPage();

		const advisory = await screen.findByTestId(
			"parlume-advisory-webhook-secret",
		);
		expect(advisory).toHaveTextContent(
			"Fabric does not check the meeting bot's events against an Attendee webhook secret.",
		);
		expect(
			within(advisory).getByRole("link", {
				name: "Add the webhook secret",
			}),
		).toHaveAttribute(
			"href",
			"/app/example-org/settings/meeting-assistant?returnTo=%2F",
		);
		expect(
			screen.queryByText("Parlume is not ready to join meetings yet."),
		).not.toBeInTheDocument();
		await screen.findByRole("combobox", { name: "Agent" });
		fireEvent.change(linkField(), { target: { value: meetingUrl } });
		expect(inviteButton()).toBeEnabled();
	});

	it("tells a member who cannot change settings who can, without a settings link", async () => {
		notReady({ meetingBot: false, canConfigure: false });
		showPage();

		const item = await screen.findByTestId("parlume-missing-meeting-bot");
		expect(item).toHaveTextContent(
			"An organization owner or admin can set it up in Settings → Meeting assistant.",
		);
		expect(within(item).queryByRole("link")).not.toBeInTheDocument();
	});

	it("lets the reader retry when the project agents cannot be loaded", async () => {
		mocks.listAgents.mockRejectedValueOnce(new Error("offline"));
		showPage();
		expect(
			await screen.findByText("Could not load project agents."),
		).toHaveAttribute("role", "alert");
		fireEvent.change(linkField(), { target: { value: meetingUrl } });
		expect(inviteButton()).toBeDisabled();

		fireEvent.click(screen.getByRole("button", { name: "Retry agents" }));
		await screen.findByRole("combobox", { name: "Agent" });
		expect(inviteButton()).toBeEnabled();
	});

	it("invites without suggestions and recap when the inviter turns them off", async () => {
		showPage();
		await readyToInvite();
		chooseListen();
		fireEvent.click(screen.getByRole("switch", { name: "label" }));
		fireEvent.click(inviteButton());
		await waitFor(() =>
			expect(mocks.start).toHaveBeenCalledWith(
				expect.objectContaining({ suggestionsEnabled: false }),
			),
		);
	});

	it("offers suggestions for the team only by default, and says who sees each choice", async () => {
		showPage();
		await readyToInvite();
		chooseListen();
		expect(
			screen.getByText(/external guests included/),
		).toBeInTheDocument();
		expect(
			screen.getByRole("radio", {
				name: "Only your team (Parlume page)",
			}),
		).toBeChecked();
		fireEvent.click(
			screen.getByRole("radio", {
				name: "Everyone in the meeting (chat)",
			}),
		);
		fireEvent.click(inviteButton());
		await waitFor(() =>
			expect(mocks.start).toHaveBeenCalledWith(
				expect.objectContaining({
					suggestionsEnabled: true,
					suggestionAudience: "MEETING",
				}),
			),
		);
	});

	it("hides the audience choice while suggestions are off", async () => {
		showPage();
		await readyToInvite();
		chooseListen();
		expect(screen.getByText("Who sees suggestions")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("switch", { name: "label" }));

		expect(screen.queryByText("Who sees suggestions")).toBeNull();
	});

	it("reports a failed invitation", async () => {
		mocks.start.mockRejectedValue(new Error("bad link"));
		showPage();
		await readyToInvite();
		fireEvent.click(inviteButton());
		expect(
			await screen.findByText(/could not join this meeting/),
		).toHaveAttribute("role", "alert");
	});

	it("shows the server's reason when it refuses the invitation", async () => {
		mocks.start.mockRejectedValue(
			new ORPCError("BAD_GATEWAY", {
				message:
					"Attendee refused the invitation (HTTP 400): meeting_url is invalid",
			}),
		);
		showPage();
		await readyToInvite();
		fireEvent.click(inviteButton());
		expect(
			await screen.findByText(
				"Attendee refused the invitation (HTTP 400): meeting_url is invalid",
			),
		).toHaveAttribute("role", "alert");
	});

	it("hides the invite form from non-editors and says why", async () => {
		showPage(false);
		const locked = await screen.findByText("Parlume is not in a meeting");
		expect(
			within(locked.closest("section") as HTMLElement).getByText(
				"Only project administrators can invite or remove Parlume.",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Invite Parlume" }),
		).not.toBeInTheDocument();
		expect(mocks.listAgents).not.toHaveBeenCalled();
	});
});

describe("ParlumePage invitation audience check", () => {
	const restricted = {
		complete: true,
		incompleteReason: null,
		restricted: [
			{ name: "Dev Two", reason: "no_access" },
			{ name: "Dev Three", reason: "external" },
		],
		checked: 4,
	};

	async function inviteAndOpenCheck() {
		showPage();
		await readyToInvite();
		fireEvent.click(inviteButton());
		return screen.findByRole("alertdialog");
	}

	it("checks who the meeting invites, then invites at once when everyone can see the project", async () => {
		showPage();
		await readyToInvite();
		fireEvent.click(inviteButton());

		await waitFor(() => expect(mocks.start).toHaveBeenCalled());
		expect(mocks.audience).toHaveBeenCalledWith({
			projectId: "example-project",
			meetingUrl,
		});
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	it("checks in the organization the page was opened in", async () => {
		showPage(true, "example-org");
		await readyToInvite();
		fireEvent.click(inviteButton());

		await waitFor(() => expect(mocks.start).toHaveBeenCalled());
		expect(mocks.audience).toHaveBeenCalledWith({
			projectId: "example-project",
			organizationId: "example-org",
			meetingUrl,
		});
	});

	it("names each restricted person and why, and what Parlume does if they join", async () => {
		mocks.audience.mockResolvedValue(restricted);

		const dialog = await inviteAndOpenCheck();

		const people = within(dialog).getByRole("list", {
			name: "People Parlume cannot confirm",
		});
		expect(within(people).getByText("Dev Two")).toBeInTheDocument();
		expect(
			within(people).getByText("No access to this project"),
		).toBeInTheDocument();
		expect(within(people).getByText("Dev Three")).toBeInTheDocument();
		expect(
			within(people).getByText("Outside your organization"),
		).toBeInTheDocument();
		expect(
			within(dialog).getByText(
				/Parlume leaves the meeting so it does not share this project's information/,
			),
		).toBeInTheDocument();
		expect(
			within(dialog).getByText(
				/pending invitation to this project count as having access/,
			),
		).toBeInTheDocument();
		expect(
			within(dialog).getByText(
				/A project Editor or Admin who is in the meeting can allow someone/,
			),
		).toBeInTheDocument();
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("invites only after the person confirms they understand", async () => {
		mocks.audience.mockResolvedValue(restricted);
		const dialog = await inviteAndOpenCheck();
		const confirm = within(dialog).getByRole("button", {
			name: "Invite Parlume",
		});

		expect(confirm).toBeDisabled();
		fireEvent.click(confirm);
		expect(mocks.start).not.toHaveBeenCalled();

		fireEvent.click(
			within(dialog).getByRole("checkbox", { name: "I understand" }),
		);
		expect(confirm).toBeEnabled();
		fireEvent.click(confirm);

		await waitFor(() =>
			expect(mocks.start).toHaveBeenCalledWith(
				expect.objectContaining({ meetingUrl }),
			),
		);
		await waitFor(() =>
			expect(screen.queryByRole("alertdialog")).toBeNull(),
		);
	});

	it("sends nothing when the person cancels", async () => {
		mocks.audience.mockResolvedValue(restricted);
		const dialog = await inviteAndOpenCheck();

		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

		await waitFor(() =>
			expect(screen.queryByRole("alertdialog")).toBeNull(),
		);
		expect(mocks.start).not.toHaveBeenCalled();
		expect(inviteButton()).toBeEnabled();
	});

	it("says a channel meeting cannot be checked and that Parlume leaves it", async () => {
		mocks.audience.mockResolvedValue({
			complete: false,
			incompleteReason: "channel",
			restricted: [],
			checked: 0,
		});

		const dialog = await inviteAndOpenCheck();

		expect(
			within(dialog).getByText(
				/Teams channel meeting.*leaves the meeting when it joins/,
			),
		).toBeInTheDocument();
	});

	it("shows a check that could not run as incomplete, never as everyone verified", async () => {
		mocks.audience.mockRejectedValue(new Error("network down"));

		const dialog = await inviteAndOpenCheck();

		expect(
			within(dialog).getByRole("heading", {
				name: "Parlume could not check everyone in this meeting",
			}),
		).toBeInTheDocument();
		expect(
			within(dialog).getByText(
				/could not see who is invited to this meeting/,
			),
		).toBeInTheDocument();
		expect(mocks.start).not.toHaveBeenCalled();
	});
});
