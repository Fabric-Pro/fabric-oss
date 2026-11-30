/**
 * PendingBacklogProposalsInbox — chat-thread image-attachment plumbing.
 *
 * Group 6 of spec `chat-thread-image-attachments`. The inbox itself
 * renders no chip — it reads `sourceMetadata.attachments` and
 * `sourceMetadata.attachmentWarnings` from the detail response and
 * passes both arrays to `BacklogChangeProposal`, which surfaces the
 * `📎 N` / `⚠ M` chips. These tests verify the plumbing end-to-end
 * by mounting the real inbox + real child and asserting on the chips
 * the child renders.
 *
 * Covers FR-26, FR-27, AC12, AC14.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const replay = vi.hoisted(() => ({ enabled: false, timeline: vi.fn() }));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => replay.enabled,
}));
beforeEach(() => {
	replay.enabled = false;
	replay.timeline.mockResolvedValue({ events: [], truncated: false });
});

const pendingProposalsList = vi.fn();
const pendingProposalsGet = vi.fn();
const teamsChannelApprove = vi.fn();
const teamsChannelReject = vi.fn();
const slackChannelApprove = vi.fn();
const slackChannelReject = vi.fn();
const teamsChatApprove = vi.fn();
const teamsChatReject = vi.fn();
const storiesCheckPmSyncConflicts = vi.fn().mockResolvedValue({ results: [] });
const storiesReformatProposalBody = vi.fn();
const draftsList = vi.fn().mockResolvedValue({ drafts: [] });
const draftsStart = vi.fn().mockResolvedValue({
	kind: "BUG",
	status: "RUNNING",
	startedAt: "2026-06-18T12:00:00.000Z",
	description: null,
	acceptanceCriteria: null,
	needsMoreInfo: null,
});
const draftsCancel = vi.fn().mockResolvedValue({ cancelled: true });
const projectsUpdate = vi.fn().mockResolvedValue({});
const projectsGetData = vi.fn().mockReturnValue({ project: {} });
const proposalsRetry = vi.fn();
const proposalsDismiss = vi.fn();
const proposalsRetryAllFailed = vi.fn();
const proposalsFailedCount = vi.fn();
const backlogApplyChanges = vi.fn();

// Both import specifiers (`@shared/lib/orpc-client` from the inbox AND
// `../../../../../shared/lib/orpc-client` from `BacklogChangeProposal`)
// resolve to the same physical module, but vitest tracks mocks per
// specifier — so we register the SAME factory at both. Otherwise the
// second mock would dedupe-replace the first, silently dropping
// `pendingProposals.list` from the inbox's view and stranding tests in
// the "All caught up" empty state.
//
// `vi.mock` is hoisted above the variable declarations at the top of
// this file, so the factories reference the `pendingProposals*` /
// `*Approve` / `*Reject` / `storiesCheckPmSyncConflicts` symbols
// indirectly via the closure that vitest re-evaluates each test. The
// factories cannot pull a shared object literal off of an outer
// variable (the hoist throws TDZ); they must each construct their own.
//
// Read endpoints (`list`, `get`) are source-agnostic and live on
// `teamsChannelMonitor`. Write endpoints (`approve`, `reject`) are
// source-specific — the inbox dispatches to the namespace matching
// `proposal.source`. We give each write endpoint its own spy so the
// dispatch-routing tests can assert which one fired.
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			decisionReplay: {
				getProposalTimeline: (...args: unknown[]) =>
					replay.timeline(...args),
			},
			teamsChannelMonitor: {
				pendingProposals: {
					list: async (input: ProposalInboxListInput) =>
						serveProposalInboxPage(
							await pendingProposalsList(input),
							input,
						),
					get: (...args: unknown[]) => pendingProposalsGet(...args),
					approve: (...args: unknown[]) =>
						teamsChannelApprove(...args),
					reject: (...args: unknown[]) => teamsChannelReject(...args),
				},
			},
			slackChannelMonitor: {
				pendingProposals: {
					approve: (...args: unknown[]) =>
						slackChannelApprove(...args),
					reject: (...args: unknown[]) => slackChannelReject(...args),
				},
			},
			teamsChatMonitor: {
				pendingProposals: {
					approve: (...args: unknown[]) => teamsChatApprove(...args),
					reject: (...args: unknown[]) => teamsChatReject(...args),
				},
			},
			update: (...args: unknown[]) => projectsUpdate(...args),
			backlog: {
				applyChanges: (...args: unknown[]) =>
					backlogApplyChanges(...args),
				proposals: {
					retry: (...args: unknown[]) => proposalsRetry(...args),
					dismiss: (...args: unknown[]) => proposalsDismiss(...args),
					retryAllFailed: (...args: unknown[]) =>
						proposalsRetryAllFailed(...args),
					failedCount: (...args: unknown[]) =>
						proposalsFailedCount(...args),
				},
				drafts: {
					list: (...args: unknown[]) => draftsList(...args),
					start: (...args: unknown[]) => draftsStart(...args),
					cancel: (...args: unknown[]) => draftsCancel(...args),
				},
			},
			stories: {
				checkPmSyncConflicts: (...args: unknown[]) =>
					storiesCheckPmSyncConflicts(...args),
				retryPmSyncBatch: vi.fn(),
				reformatProposalBody: (...args: unknown[]) =>
					storiesReformatProposalBody(...args),
			},
		},
	},
}));
vi.mock("../../../../../shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			decisionReplay: {
				getProposalTimeline: (...args: unknown[]) =>
					replay.timeline(...args),
			},
			teamsChannelMonitor: {
				pendingProposals: {
					list: async (input: ProposalInboxListInput) =>
						serveProposalInboxPage(
							await pendingProposalsList(input),
							input,
						),
					get: (...args: unknown[]) => pendingProposalsGet(...args),
					approve: (...args: unknown[]) =>
						teamsChannelApprove(...args),
					reject: (...args: unknown[]) => teamsChannelReject(...args),
				},
			},
			slackChannelMonitor: {
				pendingProposals: {
					approve: (...args: unknown[]) =>
						slackChannelApprove(...args),
					reject: (...args: unknown[]) => slackChannelReject(...args),
				},
			},
			teamsChatMonitor: {
				pendingProposals: {
					approve: (...args: unknown[]) => teamsChatApprove(...args),
					reject: (...args: unknown[]) => teamsChatReject(...args),
				},
			},
			update: (...args: unknown[]) => projectsUpdate(...args),
			backlog: {
				applyChanges: (...args: unknown[]) =>
					backlogApplyChanges(...args),
				proposals: {
					retry: (...args: unknown[]) => proposalsRetry(...args),
					dismiss: (...args: unknown[]) => proposalsDismiss(...args),
					retryAllFailed: (...args: unknown[]) =>
						proposalsRetryAllFailed(...args),
					failedCount: (...args: unknown[]) =>
						proposalsFailedCount(...args),
				},
				drafts: {
					list: (...args: unknown[]) => draftsList(...args),
					start: (...args: unknown[]) => draftsStart(...args),
					cancel: (...args: unknown[]) => draftsCancel(...args),
				},
			},
			stories: {
				checkPmSyncConflicts: (...args: unknown[]) =>
					storiesCheckPmSyncConflicts(...args),
				retryPmSyncBatch: vi.fn(),
				reformatProposalBody: (...args: unknown[]) =>
					storiesReformatProposalBody(...args),
			},
		},
	},
}));

// Stub orpc query-key builders so the inbox's invalidate-all path works
// without dragging the whole oRPC client into the test bundle.
vi.mock("@shared/lib/orpc-query-utils", async (importOriginal) => ({
	orpc: {
		projects: {
			decisionReplay: (
				await importOriginal<
					typeof import("@shared/lib/orpc-query-utils")
				>()
			).orpc.projects.decisionReplay,
			get: {
				queryOptions: () => ({
					queryKey: ["projects-get"],
					queryFn: async () => projectsGetData(),
				}),
				queryKey: () => ["projects-get"],
			},
			stories: {
				board: {
					queryKey: () => ["stories-list"],
					queryOptions: () => ({
						queryKey: ["stories-board"],
						queryFn: async () => ({ statuses: [], stories: [] }),
					}),
				},
			},
		},
	},
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		success: vi.fn(),
		error: vi.fn(),
		warning: vi.fn(),
	}),
}));

// Radix tooltip needs a ResizeObserver + hasPointerCapture in jsdom.
if (!(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver) {
	(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
}
if (!Element.prototype.hasPointerCapture) {
	Element.prototype.hasPointerCapture = () => false;
}

import { PendingBacklogProposalsInbox } from "../PendingBacklogProposalsInbox";
import {
	type ProposalInboxListInput,
	serveProposalInboxPage,
} from "./proposal-inbox-list-mock";

const PROPOSAL_ID = "proposal_1";
const PROJECT_ID = "project_1";

type RowSource =
	| "SLACK_CHANNEL"
	| "TEAMS_CHANNEL"
	| "TEAMS_CHAT"
	| "AI_UPDATE_SIDEBAR"
	| "SCOPE_DOCUMENT"
	| "ROADMAP_RECOMMENDATION";

function makeListRow(
	overrides: Partial<{
		id: string;
		source: RowSource;
		sourceMetadata: Record<string, unknown> | null;
		status:
			| "PENDING"
			| "APPROVED"
			| "APPLYING"
			| "FAILED"
			| "APPLIED"
			| "BACKLOG";
		applyError: string | null;
		errorClass: string | null;
		errorMessage: string | null;
		failedAt: string | null;
		summary: string;
	}> = {},
) {
	return {
		id: overrides.id ?? PROPOSAL_ID,
		source: overrides.source ?? "SLACK_CHANNEL",
		status: overrides.status ?? "PENDING",
		summary: overrides.summary ?? "Captured from a Slack thread",
		changeCount: 1,
		resolvedItems: [],
		remainingCount: 1,
		sourceMetadata: overrides.sourceMetadata ?? null,
		applyError: overrides.applyError ?? null,
		errorClass: overrides.errorClass ?? null,
		errorMessage: overrides.errorMessage ?? null,
		failedAt: overrides.failedAt ?? null,
		createdAt: "2026-05-23T12:00:00.000Z",
		reviewedAt: null,
		appliedAt: null,
	};
}

function makeDetail(
	overrides: Partial<{
		source: RowSource;
		sourceMetadata: Record<string, unknown> | null;
		status:
			| "PENDING"
			| "APPROVED"
			| "APPLYING"
			| "FAILED"
			| "APPLIED"
			| "BACKLOG";
		applyError: string | null;
		errorClass: string | null;
		errorMessage: string | null;
		failedAt: string | null;
	}> = {},
) {
	return {
		...makeListRow(overrides),
		createdChangeIndexes: [],
		projectId: PROJECT_ID,
		userId: "user_1",
		organizationId: null,
		proposal: {
			summary: "Captured from a Slack thread",
			contextSummary: "Discussed in #design",
			changes: [
				{
					type: "feature",
					action: "create",
					title: { to: "Add chat-thread image attachment chips" },
					description: { to: "Render the 📎 N / ⚠ M chips." },
					reasoning: "Reviewers need attachment volume at a glance.",
					sourceContext: "teams_messages",
				},
			],
		},
	};
}

function buildAttachment(id: string) {
	return {
		source: "slack" as const,
		messageTs: "1715724000.123456",
		file: {
			id,
			name: `image-${id}.png`,
			mimetype: "image/png",
			urlPrivate: "https://files.slack.com/example",
			size: 1024,
		},
	};
}

function renderInbox(
	options: {
		defaultFilter?: "all" | "failed" | "backlog";
		hasPMTool?: boolean;
		pmToolName?: string;
		pmConfig?: { mcpConfigId: string; containerId: string };
		aiRecommendedLifecycleEnabled?: boolean;
	} = {},
) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	const utils = render(
		<QueryClientProvider client={client}>
			<PendingBacklogProposalsInbox
				open
				onOpenChange={vi.fn()}
				projectId={PROJECT_ID}
				organizationId={null}
				defaultFilter={options.defaultFilter}
				hasPMTool={options.hasPMTool}
				pmToolName={options.pmToolName}
				pmConfig={options.pmConfig}
				aiRecommendedLifecycleEnabled={
					options.aiRecommendedLifecycleEnabled
				}
			/>
		</QueryClientProvider>,
	);
	return { ...utils, client };
}

describe("PendingBacklogProposalsInbox — chat-thread attachment plumbing", () => {
	beforeEach(() => {
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		teamsChannelApprove.mockReset();
		teamsChannelReject.mockReset();
		slackChannelApprove.mockReset();
		slackChannelReject.mockReset();
		teamsChatApprove.mockReset();
		teamsChatReject.mockReset();
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
		proposalsRetry.mockReset();
		proposalsDismiss.mockReset();
		proposalsRetryAllFailed.mockReset();
		proposalsFailedCount.mockReset();
	});

	afterEach(() => {
		// React Testing Library auto-cleanup runs in vitest.setup; this is
		// belt-and-suspenders against shared module-level fakes.
	});

	it("renders the 📎 4 chip via the child when the detail row carries 4 attachments and 0 warnings", async () => {
		const sourceMetadata = {
			channelName: "design",
			attachments: [
				buildAttachment("F1"),
				buildAttachment("F2"),
				buildAttachment("F3"),
				buildAttachment("F4"),
			],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(makeDetail({ sourceMetadata }));

		renderInbox();

		// Drill into the detail view by clicking the row.
		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		const chip = await screen.findByRole("img", {
			name: "4 image attachments from chat thread",
		});
		expect(chip).toBeInTheDocument();
		expect(chip).toHaveTextContent("4");
		// No warning chip on the happy path.
		expect(
			screen.queryByRole("img", { name: /attachment warning/i }),
		).not.toBeInTheDocument();
	});

	it("renders no chips via the child when the detail row carries 0 attachments and 0 warnings", async () => {
		const sourceMetadata = {
			channelName: "design",
			attachments: [],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(makeDetail({ sourceMetadata }));

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		// Wait for the detail to mount — the proposal card heading is
		// the stable signal that BacklogChangeProposal has rendered.
		await screen.findByText(/Proposed Backlog Changes/);

		expect(
			screen.queryByRole("img", { name: /image attachment/i }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("img", { name: /attachment warning/i }),
		).not.toBeInTheDocument();
	});

	it("renders both chips via the child when the detail row carries 1 attachment + 2 warnings (PENDING)", async () => {
		const sourceMetadata = {
			channelName: "design",
			attachments: [buildAttachment("F1")],
			attachmentWarnings: [
				{ source: "slack", refId: "F2", reason: "unsupported_mime" },
				{ source: "slack", refId: "F3", reason: "image_too_large" },
			],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ sourceMetadata, status: "PENDING" }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ sourceMetadata, status: "PENDING" }),
		);

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		expect(
			await screen.findByRole("img", {
				name: "1 image attachment from chat thread",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("img", { name: "2 attachment warnings" }),
		).toBeInTheDocument();
	});

	it("renders no chips via the child for legacy rows whose sourceMetadata.attachments is undefined (FR-27)", async () => {
		// Legacy row — `sourceMetadata` exists but has no `attachments`
		// or `attachmentWarnings` keys. The defensive reader returns
		// `[]` for both so the child stays quiet and the page does NOT
		// crash on the missing keys.
		const sourceMetadata = { channelName: "design" };
		pendingProposalsList.mockResolvedValue([
			makeListRow({ sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(makeDetail({ sourceMetadata }));

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		await screen.findByText(/Proposed Backlog Changes/);

		expect(
			screen.queryByRole("img", { name: /image attachment/i }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("img", { name: /attachment warning/i }),
		).not.toBeInTheDocument();
	});

	it("treats sourceMetadata === null as legacy (no crash, no chips)", async () => {
		// Older rows may also arrive with a null `sourceMetadata` —
		// confirm the defensive readers don't blow up on null.
		pendingProposalsList.mockResolvedValue([
			makeListRow({ sourceMetadata: null }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ sourceMetadata: null }),
		);

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		await screen.findByText(/Proposed Backlog Changes/);

		expect(
			screen.queryByRole("img", { name: /image attachment/i }),
		).not.toBeInTheDocument();
	});

	it("treats non-array attachments JSON as empty (defensive against corrupt JSON)", async () => {
		// `sourceMetadata.attachments` is a plain object (not an array)
		// — the orchestrator never writes this shape, but the readers
		// must defend against it so a malformed row never crashes the
		// inbox.
		const sourceMetadata = {
			attachments: { not: "an array" },
			attachmentWarnings: "also not an array",
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(makeDetail({ sourceMetadata }));

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		await screen.findByText(/Proposed Backlog Changes/);

		expect(
			screen.queryByRole("img", { name: /image attachment/i }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("img", { name: /attachment warning/i }),
		).not.toBeInTheDocument();
	});

	// ----- Source-routing regression tests (PR validation finding) -----
	//
	// Bug discovered live during PR validation: the inbox unconditionally
	// called `teamsChannelMonitor.pendingProposals.approve` regardless of
	// `proposal.source`, and the Teams approve procedure's source filter
	// (`collectTeamsAttachmentRefs`) silently dropped Slack-source refs.
	// These tests pin the dispatch behavior so that:
	//   • SLACK_CHANNEL proposals → slackChannelMonitor.approve/reject
	//   • TEAMS_CHANNEL proposals → teamsChannelMonitor.approve/reject
	//   • TEAMS_CHAT    proposals → teamsChatMonitor.approve/reject
	// and so the wrong endpoint is never invoked.

	it("approves a SLACK_CHANNEL proposal via slackChannelMonitor (NOT teamsChannelMonitor)", async () => {
		const sourceMetadata = {
			channelName: "design",
			attachments: [buildAttachment("F1")],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source: "SLACK_CHANNEL", sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ source: "SLACK_CHANNEL", sourceMetadata }),
		);
		slackChannelApprove.mockResolvedValue({ status: "ok" });

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		const applyButton = await screen.findByRole("button", {
			name: /^Approve all/,
		});
		applyButton.click();

		await waitFor(() => {
			expect(slackChannelApprove).toHaveBeenCalledTimes(1);
		});
		expect(teamsChannelApprove).not.toHaveBeenCalled();
		expect(teamsChatApprove).not.toHaveBeenCalled();

		expect(slackChannelApprove).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: PROJECT_ID,
				proposalId: PROPOSAL_ID,
			}),
		);
	});

	it("approves a TEAMS_CHANNEL proposal via teamsChannelMonitor (NOT slackChannelMonitor)", async () => {
		const sourceMetadata = {
			channelName: "design",
			attachments: [],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source: "TEAMS_CHANNEL", sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ source: "TEAMS_CHANNEL", sourceMetadata }),
		);
		teamsChannelApprove.mockResolvedValue({ status: "ok" });

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		const applyButton = await screen.findByRole("button", {
			name: /^Approve all/,
		});
		applyButton.click();

		await waitFor(() => {
			expect(teamsChannelApprove).toHaveBeenCalledTimes(1);
		});
		expect(slackChannelApprove).not.toHaveBeenCalled();
		expect(teamsChatApprove).not.toHaveBeenCalled();
	});

	it("approves a TEAMS_CHAT proposal via teamsChatMonitor (NOT teamsChannelMonitor or slackChannelMonitor)", async () => {
		const sourceMetadata = {
			channelName: "design",
			attachments: [],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source: "TEAMS_CHAT", sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ source: "TEAMS_CHAT", sourceMetadata }),
		);
		teamsChatApprove.mockResolvedValue({ status: "ok" });

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		const applyButton = await screen.findByRole("button", {
			name: /^Approve all/,
		});
		applyButton.click();

		await waitFor(() => {
			expect(teamsChatApprove).toHaveBeenCalledTimes(1);
		});
		expect(slackChannelApprove).not.toHaveBeenCalled();
		expect(teamsChannelApprove).not.toHaveBeenCalled();
	});

	it("deletes a rejected SLACK_CHANNEL proposal via slackChannelMonitor (NOT teamsChannelMonitor)", async () => {
		// The internal BACKLOG state is presented as the recoverable Rejected
		// panel. Its terminal action still routes through the existing reject
		// endpoint so the audit record is retained.
		const sourceMetadata = {
			channelName: "design",
			attachments: [buildAttachment("F1")],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "SLACK_CHANNEL",
				sourceMetadata,
				status: "BACKLOG",
			}),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({
				source: "SLACK_CHANNEL",
				sourceMetadata,
				status: "BACKLOG",
			}),
		);
		slackChannelReject.mockResolvedValue({ status: "ok" });

		// defaultFilter="backlog" opens the legacy BACKLOG rows in the Rejected
		// proposals panel.
		renderInbox({ defaultFilter: "backlog" });

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		const deleteButton = await screen.findByRole("button", {
			name: /Delete proposal/,
		});
		deleteButton.click();

		await waitFor(() => {
			expect(slackChannelReject).toHaveBeenCalledTimes(1);
		});
		expect(teamsChannelReject).not.toHaveBeenCalled();
		expect(teamsChatReject).not.toHaveBeenCalled();
	});

	it("offers Reject all, to Rejected, as the only non-approve action on a pending proposal", async () => {
		const sourceMetadata = {
			channelName: "design",
			attachments: [],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "SLACK_CHANNEL",
				sourceMetadata,
				status: "PENDING",
			}),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({
				source: "SLACK_CHANNEL",
				sourceMetadata,
				status: "PENDING",
			}),
		);

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		// The stored transition remains PENDING -> BACKLOG, but the user-facing
		// action reflects the agreed Rejected terminology. Its accessible name
		// must match the visible intent.
		await screen.findByRole("button", {
			name: "Move every open item in this proposal to Rejected proposals",
		});
		expect(
			screen.queryByRole("button", { name: /Delete proposal/ }),
		).toBeNull();
		expect(
			screen.queryByRole("button", {
				name: "Reject all proposed changes",
			}),
		).toBeNull();
	});

	it("maps legacy BACKLOG rows to the Rejected proposals UI", async () => {
		pendingProposalsList.mockImplementation(
			(input: { status?: string[] }) =>
				input.status?.includes("BACKLOG")
					? [makeListRow({ status: "BACKLOG" })]
					: [],
		);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ status: "BACKLOG" }),
		);

		renderInbox({ defaultFilter: "backlog" });

		expect(
			await screen.findByRole("heading", { name: "Rejected proposals" }),
		).toBeInTheDocument();
		expect(await screen.findByText("Rejected")).toBeInTheDocument();
		expect(screen.queryByText(/^Backlog$/)).not.toBeInTheDocument();

		screen.getByText(/Captured from a Slack thread/).click();

		expect(
			await screen.findByRole("button", {
				name: /Restore & Apply Selected/,
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /Delete proposal/ }),
		).toBeInTheDocument();
	});

	it("says which item a Rejected proposal was merged into as a duplicate", async () => {
		pendingProposalsList.mockImplementation(
			(input: { status?: string[] }) =>
				input.status?.includes("BACKLOG")
					? [
							makeListRow({
								id: "merged-row",
								status: "BACKLOG",
								summary: "Export queue",
								sourceMetadata: {
									rejectionNote: {
										kind: "merged_duplicate",
										intoProposalId: "example-target",
										intoChangeIndex: 0,
										intoItemTitle: "Queue exports",
										mergedAt: "2026-01-05T10:00:00.000Z",
									},
								},
							}),
							makeListRow({ status: "BACKLOG" }),
						]
					: [],
		);

		renderInbox({ defaultFilter: "backlog" });

		expect(
			await screen.findByText("Merged into “Queue exports”"),
		).toBeInTheDocument();
		// A proposal rejected any other way carries no such note.
		expect(screen.getAllByText(/^Merged into/)).toHaveLength(1);
	});

	it("shows a Rejected empty state without exposing the BACKLOG label", async () => {
		pendingProposalsList.mockResolvedValue([]);

		renderInbox({ defaultFilter: "backlog" });

		expect(
			await screen.findByRole("heading", { name: "Rejected proposals" }),
		).toBeInTheDocument();
		expect(
			await screen.findByRole("heading", {
				name: "No rejected proposals",
			}),
		).toBeInTheDocument();
		expect(screen.queryByText(/backlog/i)).not.toBeInTheDocument();
	});

	it("waits for the detail query before rendering chips so legacy proposals never momentarily flash a chip", async () => {
		const sourceMetadata = {
			attachments: [buildAttachment("F1")],
			attachmentWarnings: [],
		};
		pendingProposalsList.mockResolvedValue([
			makeListRow({ sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue(makeDetail({ sourceMetadata }));

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();

		// The chip should appear after the detail query resolves.
		await waitFor(() => {
			expect(
				screen.getByRole("img", {
					name: "1 image attachment from chat thread",
				}),
			).toBeInTheDocument();
		});
	});
});

// ============================================================================
// PM-tool sync switches — user-controlled sync for monitored-channel proposals.
//
// When the project has a PM tool configured (`hasPMTool`), each open item of
// the shared `BacklogChangeProposal` carries its own "Sync to {PM Tool}"
// switch, on by default, and one switch sets them all. Turning an item off
// approves it in Fabric only. The reviewer's choice is forwarded to the
// source-specific `approve()` as an explicit `syncToPM` boolean.
// ============================================================================

describe("PendingBacklogProposalsInbox — PM-tool sync switches", () => {
	beforeEach(() => {
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		teamsChannelApprove.mockReset();
		slackChannelApprove.mockReset();
		teamsChatApprove.mockReset();
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
	});

	const ITEM_SWITCH =
		"Sync Add chat-thread image attachment chips to Fizzy when approved";

	it("renders no sync switch and no sync checkbox when the project has no PM tool", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source: "SLACK_CHANNEL" }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ source: "SLACK_CHANNEL" }),
		);

		renderInbox(); // hasPMTool defaults to false

		(await screen.findByText(/Captured from a Slack thread/)).click();
		await screen.findByText(/Proposed Backlog Changes/);

		expect(screen.queryByRole("switch")).not.toBeInTheDocument();
		expect(
			screen.queryByRole("checkbox", { name: /Also sync to/i }),
		).not.toBeInTheDocument();
	});

	it("renders each item's sync switch ON by default when the project has a PM tool", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source: "SLACK_CHANNEL" }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ source: "SLACK_CHANNEL" }),
		);

		renderInbox({ hasPMTool: true, pmToolName: "Fizzy" });

		(await screen.findByText(/Captured from a Slack thread/)).click();

		expect(
			await screen.findByRole("switch", { name: ITEM_SWITCH }),
		).toBeChecked();
		expect(
			screen.getByRole("switch", {
				name: "Sync approved items to Fizzy",
			}),
		).toBeChecked();
		// The whole-proposal checkbox belongs to the AI Update flow only.
		expect(
			screen.queryByRole("checkbox", { name: /Also sync to/i }),
		).not.toBeInTheDocument();
	});

	it("approves with syncToPM:true when the switch is left on", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source: "SLACK_CHANNEL" }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ source: "SLACK_CHANNEL" }),
		);
		slackChannelApprove.mockResolvedValue({ status: "ok" });

		renderInbox({ hasPMTool: true, pmToolName: "Fizzy" });

		(await screen.findByText(/Captured from a Slack thread/)).click();
		(await screen.findByRole("button", { name: /^Approve all/ })).click();

		await waitFor(() => {
			expect(slackChannelApprove).toHaveBeenCalledTimes(1);
		});
		expect(slackChannelApprove).toHaveBeenCalledWith(
			expect.objectContaining({ syncToPM: true }),
		);
	});

	it("approves with syncToPM:false when the reviewer turns the item's switch off (Fabric-only)", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source: "SLACK_CHANNEL" }),
		]);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ source: "SLACK_CHANNEL" }),
		);
		slackChannelApprove.mockResolvedValue({ status: "ok" });

		renderInbox({ hasPMTool: true, pmToolName: "Fizzy" });

		(await screen.findByText(/Captured from a Slack thread/)).click();

		const itemSwitch = await screen.findByRole("switch", {
			name: ITEM_SWITCH,
		});
		// fireEvent (act-wrapped) drives the controlled Radix switch toggle
		// and flushes the re-render; a raw DOM `.click()` does not in jsdom.
		fireEvent.click(itemSwitch);
		await waitFor(() => expect(itemSwitch).not.toBeChecked());

		const approve = screen.getByRole("button", {
			name: "Approve Add chat-thread image attachment chips",
		});
		await waitFor(() => expect(approve).toBeEnabled());
		fireEvent.click(approve);

		await waitFor(() => {
			expect(slackChannelApprove).toHaveBeenCalledTimes(1);
		});
		expect(slackChannelApprove).toHaveBeenCalledWith(
			expect.objectContaining({
				syncToPM: false,
				approvedChangeIndexes: [0],
			}),
		);
	});

	it("keeps the whole-proposal sync checkbox, and no per-item switch, on a Rejected proposal", async () => {
		pendingProposalsList.mockImplementation(
			async (input: { status?: string[] }) =>
				input.status?.includes("BACKLOG")
					? [makeListRow({ status: "BACKLOG" })]
					: [],
		);
		pendingProposalsGet.mockResolvedValue(
			makeDetail({ status: "BACKLOG" }),
		);

		renderInbox({
			defaultFilter: "backlog",
			hasPMTool: true,
			pmToolName: "Fizzy",
		});

		(await screen.findByText(/Captured from a Slack thread/)).click();

		expect(
			await screen.findByRole("checkbox", {
				name: /Also sync to Fizzy/i,
			}),
		).toBeInTheDocument();
		expect(screen.queryByRole("switch")).not.toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /Restore & Apply Selected/ }),
		).toBeInTheDocument();
	});
});

// ============================================================================
// AI Update sidebar failure rows — TG6 of the sync-failure-retry spec.
//
// These tests cover the new failure surface added on top of the existing
// inbox: AI Update source pill, plain-English copy via failureClassToCopy,
// Show-details expander, per-row Retry routing to the new
// `projects.backlog.proposals.retry` procedure (NOT the channel-monitor
// approve endpoint), and the confirm-dismiss → `proposals.dismiss` path.
// ============================================================================

describe("PendingBacklogProposalsInbox — failed AI Update sidebar rows", () => {
	beforeEach(() => {
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		teamsChannelApprove.mockReset();
		teamsChannelReject.mockReset();
		slackChannelApprove.mockReset();
		slackChannelReject.mockReset();
		teamsChatApprove.mockReset();
		teamsChatReject.mockReset();
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
		proposalsRetry.mockReset();
		proposalsDismiss.mockReset();
		proposalsRetryAllFailed.mockReset();
		proposalsFailedCount.mockReset();
	});

	it("renders the AI Update source pill, plain-English copy, Show-details expander, and Retry/Dismiss buttons for a FAILED sidebar row", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "AI_UPDATE_SIDEBAR",
				status: "FAILED",
				summary: "5 proposed change(s) from analysis",
				errorClass: "PmAuthError",
				errorMessage: "401 — Bearer token expired",
				applyError: "401 — Bearer token expired",
				failedAt: "2026-05-28T10:00:00.000Z",
			}),
		]);

		renderInbox();

		// Source label uses the new AI Update copy. The row holds the
		// exact "AI Update" text; the sheet header/summary do not, so
		// a single-element match is correct.
		expect(
			await screen.findByText("AI Update", { selector: "span" }),
		).toBeInTheDocument();

		// Plain-English copy mapped from `PmAuthError`.
		expect(
			screen.getByText(/credentials are invalid/i),
		).toBeInTheDocument();

		// Show-details expander surfaces the raw errorMessage on demand.
		const showDetails = screen.getByText("Show details");
		expect(showDetails).toBeInTheDocument();

		// Per-row Retry and Dismiss buttons.
		expect(
			screen.getByRole("button", { name: /Retry this failed proposal/i }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", {
				name: /Dismiss this failed proposal/i,
			}),
		).toBeInTheDocument();
	});

	it("clicking Retry on a sidebar row calls the new proposals.retry procedure (NOT a channel-monitor approve endpoint)", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "AI_UPDATE_SIDEBAR",
				status: "FAILED",
				errorClass: "PmRateLimitError",
				errorMessage: "429 — slow down",
			}),
		]);
		proposalsRetry.mockResolvedValue({
			workflowId: "wf_retry_1",
			dedupCollisionCount: 0,
			message: "Retry queued.",
		});

		renderInbox();

		const retryButton = await screen.findByRole("button", {
			name: /Retry this failed proposal/i,
		});
		retryButton.click();

		await waitFor(() => {
			expect(proposalsRetry).toHaveBeenCalledTimes(1);
		});
		expect(proposalsRetry).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
			organizationId: null,
			proposalId: PROPOSAL_ID,
		});
		// Source-aware dispatch must NOT route to channel-monitor approve.
		expect(teamsChannelApprove).not.toHaveBeenCalled();
		expect(slackChannelApprove).not.toHaveBeenCalled();
		expect(teamsChatApprove).not.toHaveBeenCalled();
	});

	it("clicking Dismiss opens a confirm dialog; confirming calls the dismiss procedure and surfaces a toast", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "AI_UPDATE_SIDEBAR",
				status: "FAILED",
				errorClass: "PmCreateError",
				errorMessage: "Server error 500",
			}),
		]);
		proposalsDismiss.mockResolvedValue({
			success: true,
			syncLogId: "log_1",
		});

		// We need the actual toast spy from sonner.
		const { toast } = await import("sonner");

		renderInbox();

		const dismissButton = await screen.findByRole("button", {
			name: /Dismiss this failed proposal/i,
		});
		dismissButton.click();

		// Confirm dialog opens — verify copy.
		expect(
			await screen.findByText(/A record will be kept in Sync History/i),
		).toBeInTheDocument();

		// Confirm dismissal — the AlertDialogAction renders an actual
		// button with text "Dismiss" inside the dialog.
		const dialog = screen.getByRole("alertdialog");
		const { getByRole } = await import("@testing-library/react").then(
			(m) => ({
				getByRole: (role: string, opts?: { name: RegExp }) =>
					m.within(dialog).getByRole(role, opts),
			}),
		);
		const confirmButton = getByRole("button", { name: /^Dismiss$/i });
		confirmButton.click();

		await waitFor(() => {
			expect(proposalsDismiss).toHaveBeenCalledTimes(1);
		});
		expect(proposalsDismiss).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
			organizationId: null,
			proposalId: PROPOSAL_ID,
		});

		// The success toast carries the audit-trail copy.
		await waitFor(() => {
			expect(toast.success).toHaveBeenCalled();
		});
		const calls = (toast.success as ReturnType<typeof vi.fn>).mock.calls;
		const lastCall = calls[calls.length - 1];
		expect(lastCall?.[0]).toMatch(/Dismissed/i);
	});

	it("cancels the dismiss flow without calling the dismiss procedure when Cancel is clicked", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "AI_UPDATE_SIDEBAR",
				status: "FAILED",
				errorClass: "default",
			}),
		]);

		renderInbox();

		const dismissButton = await screen.findByRole("button", {
			name: /Dismiss this failed proposal/i,
		});
		dismissButton.click();

		const dialog = await screen.findByRole("alertdialog");
		const within = (await import("@testing-library/react")).within;
		const cancelButton = within(dialog).getByRole("button", {
			name: /Cancel/i,
		});
		cancelButton.click();

		// Allow microtasks; dismiss must NOT fire.
		await new Promise((r) => setTimeout(r, 0));
		expect(proposalsDismiss).not.toHaveBeenCalled();
	});

	it("falls back to the default copy when errorClass is null (legacy FAILED row)", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "AI_UPDATE_SIDEBAR",
				status: "FAILED",
				errorClass: null,
				errorMessage: null,
				applyError: "Pre-migration legacy error text",
			}),
		]);

		renderInbox();

		// Default copy is rendered (the failureClassToCopy fallback).
		// The default copy contains "Couldn't sync this proposal." and
		// also the "Show details." sentence — we anchor on the unique
		// prefix to avoid matching the expander summary below.
		expect(
			await screen.findByText(/Couldn't sync this proposal/i),
		).toBeInTheDocument();
		// Raw applyError is still surfaced behind the expander; we
		// match the exact summary text to disambiguate from the body
		// copy that also contains the "Show details" string.
		expect(screen.getByText("Show details")).toBeInTheDocument();
	});

	it("when defaultFilter='failed' is provided, the inbox calls scrollIntoView on the Failed section", async () => {
		// jsdom doesn't implement scrollIntoView; install a spy. We mount
		// the inbox with `defaultFilter="failed"` and a single FAILED row
		// — once the list resolves, the auto-scroll effect should fire
		// scrollIntoView once on the Failed section node.
		const scrollSpy = vi.fn();
		const original = Element.prototype.scrollIntoView;
		Element.prototype.scrollIntoView = scrollSpy as never;
		try {
			pendingProposalsList.mockResolvedValue([
				makeListRow({
					source: "AI_UPDATE_SIDEBAR",
					status: "FAILED",
					errorClass: "PmRateLimitError",
				}),
			]);

			renderInbox({ defaultFilter: "failed" });

			await screen.findByText(/PM tool rate limit/i);

			await waitFor(() => {
				expect(scrollSpy).toHaveBeenCalled();
			});
		} finally {
			Element.prototype.scrollIntoView = original;
		}
	});
});

// ---------------------------------------------------------------------------
// Bug 1429 / Codex Fix D — forbidEpics gated on the proposal source
// ---------------------------------------------------------------------------
//
// The inbox surfaces ALL `PendingBacklogProposalSource` rows, including
// `AI_UPDATE_SIDEBAR` (the general AI Update flow, e.g. FAILED rows). For the
// three channel-monitor sources (TEAMS_CHANNEL / TEAMS_CHAT / SLACK_CHANNEL)
// the child must normalize epic→feature (forbidEpics). For AI_UPDATE_SIDEBAR
// `epic` is first-class and must NOT be rewritten — otherwise the detail-view
// approve would send a feature instead of the epic.

function makeEpicDetail(source: RowSource) {
	return {
		...makeListRow({ source, summary: `Epic proposal from ${source}` }),
		createdChangeIndexes: [],
		projectId: PROJECT_ID,
		userId: "user_1",
		organizationId: null,
		proposal: {
			summary: `Epic proposal from ${source}`,
			contextSummary: "Big initiative",
			changes: [
				{
					type: "epic",
					action: "create",
					title: { to: "Mobile launch initiative" },
					description: { to: "A large strategic initiative." },
					reasoning: "Spans many features.",
					sourceContext: "teams_messages",
				},
			],
		},
	};
}

describe("PendingBacklogProposalsInbox — forbidEpics source gating (Bug 1429 / Codex D)", () => {
	beforeEach(() => {
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
	});

	it("AI_UPDATE_SIDEBAR: an epic CREATE keeps the raw Epic badge and renders NO Feature/Bug selector (epics stay first-class)", async () => {
		const detail = makeEpicDetail("AI_UPDATE_SIDEBAR");
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "AI_UPDATE_SIDEBAR",
				summary: "Epic proposal from AI_UPDATE_SIDEBAR",
			}),
		]);
		pendingProposalsGet.mockResolvedValue(detail);

		renderInbox();
		(
			await screen.findByText(/Epic proposal from AI_UPDATE_SIDEBAR/)
		).click();
		await screen.findByText(/Proposed Backlog Changes/);

		// No epic→feature normalization → no Feature/Bug selector for the row,
		// and the raw "epic" type badge is shown.
		expect(
			screen.queryByRole("radiogroup", {
				name: /Work item type for "Mobile launch initiative"/,
			}),
		).not.toBeInTheDocument();
		expect(screen.getByText("epic")).toBeInTheDocument();
	});

	it.each(["TEAMS_CHANNEL", "TEAMS_CHAT", "SLACK_CHANNEL"] as const)(
		"%s: an epic CREATE normalizes to FEATURE and renders the Feature/Bug selector",
		async (source) => {
			const detail = makeEpicDetail(source);
			pendingProposalsList.mockResolvedValue([
				makeListRow({
					source,
					summary: `Epic proposal from ${source}`,
				}),
			]);
			pendingProposalsGet.mockResolvedValue(detail);

			renderInbox();
			(
				await screen.findByText(
					new RegExp(`Epic proposal from ${source}`),
				)
			).click();
			await screen.findByText(/Proposed Backlog Changes/);

			// Channel-monitor source → epic normalized to feature → selector shown.
			const group = await screen.findByRole("radiogroup", {
				name: /Work item type for "Mobile launch initiative"/,
			});
			expect(group).toBeInTheDocument();
			expect(
				within(group).queryByRole("radio", { name: /Epic/i }),
			).toBeNull();
		},
	);
});

// The review panel links each monitored-conversation proposal back to where it
// came from. A Teams group chat stores `chatTopic` + `chatWebUrl` (never a
// channel name), and Graph can return no per-message link, so the panel must
// fall back to the chat itself rather than render nothing.
describe("PendingBacklogProposalsInbox — link back to the source conversation", () => {
	const chatTranscript =
		"[Reviewer] The provider settings page errors on save.";

	beforeEach(() => {
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
	});

	async function openProposal(
		source: RowSource,
		sourceMetadata: Record<string, unknown>,
		teamsChatSourceLink: string | null = null,
	) {
		pendingProposalsList.mockResolvedValue([
			makeListRow({ source, sourceMetadata }),
		]);
		pendingProposalsGet.mockResolvedValue({
			...makeDetail({ source, sourceMetadata }),
			teamsChatSourceLink,
		});
		renderInbox();
		(await screen.findByText(/Captured from a Slack thread/)).click();
		await screen.findByText(/Proposed Backlog Changes/);
	}

	it("TEAMS_CHAT without a message link: names the chat, links to the chat, and shows the conversation", async () => {
		await openProposal("TEAMS_CHAT", {
			linkedChatId: "linked_chat_1",
			chatTopic: "Example Action Team",
			chatWebUrl: "https://teams.example.com/chat/example-chat",
			threadRootId: "msg_1",
			threadRootWebLink: null,
			transcript: chatTranscript,
		});

		expect(
			screen.getByText("Based on a conversation in"),
		).toBeInTheDocument();
		expect(screen.getByText("Example Action Team")).toBeInTheDocument();
		expect(
			screen.getByRole("link", {
				name: "Open original message in Microsoft Teams",
			}),
		).toHaveAttribute(
			"href",
			"https://teams.example.com/chat/example-chat",
		);

		fireEvent.click(screen.getByText("See original conversation"));
		expect(screen.getByText(chatTranscript)).toBeVisible();
	});

	it("TEAMS_CHAT with no stored link: links to the root message through the server-built deep link", async () => {
		// The shape monitored chats actually produce: Graph returns no webUrl for
		// chat messages and the chat's own webUrl was never captured.
		const deepLink =
			"https://teams.microsoft.com/l/message/19:example-chat@thread.v2/1726000000000?context=%7B%22contextType%22%3A%22chat%22%7D";
		await openProposal(
			"TEAMS_CHAT",
			{
				linkedChatId: "linked_chat_1",
				chatTopic: "Example Action Team",
				chatWebUrl: null,
				threadRootId: "1726000000000",
				threadRootWebLink: null,
				transcript: chatTranscript,
			},
			deepLink,
		);

		expect(
			screen.getByRole("link", {
				name: "Open original message in Microsoft Teams",
			}),
		).toHaveAttribute("href", deepLink);
	});

	it("TEAMS_CHAT with a message link: prefers the thread link over the chat link", async () => {
		await openProposal("TEAMS_CHAT", {
			chatTopic: "Example Action Team",
			chatWebUrl: "https://teams.example.com/chat/example-chat",
			threadRootWebLink:
				"https://teams.example.com/chat/example-chat/msg_1",
			transcript: chatTranscript,
		});

		expect(
			screen.getByRole("link", {
				name: "Open original message in Microsoft Teams",
			}),
		).toHaveAttribute(
			"href",
			"https://teams.example.com/chat/example-chat/msg_1",
		);
	});

	it("TEAMS_CHAT list row: badges the chat topic", async () => {
		pendingProposalsList.mockResolvedValue([
			makeListRow({
				source: "TEAMS_CHAT",
				sourceMetadata: { chatTopic: "Example Action Team" },
			}),
		]);
		renderInbox();

		expect(
			await screen.findByText("Posted in Example Action Team"),
		).toBeInTheDocument();
	});

	it("TEAMS_CHANNEL: keeps the #channel label and thread link, and shows the conversation", async () => {
		await openProposal("TEAMS_CHANNEL", {
			channelDisplayName: "general",
			channelWebUrl: "https://teams.example.com/channel/general",
			threadRootWebLink:
				"https://teams.example.com/channel/general/msg_1",
			transcript: chatTranscript,
		});

		expect(screen.getByText("Based on a thread in")).toBeInTheDocument();
		expect(screen.getByText("#general")).toBeInTheDocument();
		expect(
			screen.getByRole("link", {
				name: "Open original message in Microsoft Teams",
			}),
		).toHaveAttribute(
			"href",
			"https://teams.example.com/channel/general/msg_1",
		);
		expect(
			screen.getByText("See original conversation"),
		).toBeInTheDocument();
	});
});

describe("PendingBacklogProposalsInbox — forwards projectId for in-review drafting", () => {
	beforeEach(() => {
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
		draftsList.mockReset();
		draftsList.mockResolvedValue({ drafts: [] });
		draftsStart.mockReset();
		draftsStart.mockResolvedValue({
			kind: "BUG",
			status: "RUNNING",
			startedAt: "2026-06-18T12:00:00.000Z",
			description: null,
			acceptanceCriteria: null,
			needsMoreInfo: null,
		});
		proposalsFailedCount.mockReset();
	});

	// Drafting is now EXPLICIT ("Draft with AI"), never automatic on open — so a
	// reviewer opening a proposal must NOT trigger a draft (no surprise spend).
	// The hook still reads the shared state (drafts.list) with the forwarded
	// projectId + proposalId so the button works.
	it("opening a proposal does NOT auto-draft, but forwards projectId/proposalId to the draft state read", async () => {
		pendingProposalsList.mockResolvedValue([makeListRow()]);
		pendingProposalsGet.mockResolvedValue(makeDetail());

		renderInbox();

		const row = await screen.findByText(/Captured from a Slack thread/);
		row.click();
		const openBtn = await screen.findByRole("button", {
			name: /open full detail to review/i,
		});
		openBtn.click();

		// The hook reads the shared draft state with the forwarded context…
		await waitFor(() => expect(draftsList).toHaveBeenCalled());
		expect(draftsList).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: PROJECT_ID,
				proposalId: PROPOSAL_ID,
			}),
		);
		// …but opening must NOT start a draft (explicit only).
		expect(draftsStart).not.toHaveBeenCalled();
	});
});

// ============================================================================
// Roadmap recommendation batches (Fizzy #2208 W1/W2, #2211 W5).
// ============================================================================

describe("PendingBacklogProposalsInbox — Roadmap recommendation batches", () => {
	const PM_CONFIG = { mcpConfigId: "mcp_1", containerId: "board_1" };

	function recommendationDetail(
		overrides: Partial<{
			status: "PENDING" | "FAILED";
			errorMessage: string | null;
			appliedChangeIndexes: number[];
			createdChangeIndexes: number[];
		}> = {},
	) {
		const applied = overrides.appliedChangeIndexes ?? [];
		return {
			...makeListRow({
				source: "ROADMAP_RECOMMENDATION",
				summary: "Recommended features for the Roadmap",
				status: overrides.status ?? "PENDING",
				errorMessage: overrides.errorMessage ?? null,
				sourceMetadata: {
					entryPoint: "MATURE_ROADMAP",
					requestedAt: "2026-09-20T12:00:00.000Z",
				},
			}),
			changeCount: 2,
			appliedChangeIndexes: applied,
			// As the server sends them: every applied item is resolved, and
			// unless told otherwise each one created its ticket.
			createdChangeIndexes: overrides.createdChangeIndexes ?? applied,
			resolvedItems: applied.map((changeIndex) => ({
				changeIndex,
				reason: "applied",
			})),
			remainingCount: 2 - applied.length,
			projectId: PROJECT_ID,
			userId: "user_1",
			organizationId: null,
			proposal: {
				summary: "Recommended features for the Roadmap",
				contextSummary: "From the project brief and documents",
				changes: [
					{
						type: "feature",
						action: "create",
						title: { to: "Saved searches" },
						description: { to: "Let people save a search." },
						reasoning: "Asked for in the brief.",
						sourceContext: "multiple",
					},
					{
						type: "feature",
						action: "create",
						title: { to: "Export to CSV" },
						description: { to: "Export any list to CSV." },
						reasoning: "Named in the scope document.",
						sourceContext: "multiple",
					},
				],
			},
		};
	}

	function listWith(detail: ReturnType<typeof recommendationDetail>) {
		pendingProposalsList.mockResolvedValue([detail]);
		pendingProposalsGet.mockResolvedValue(detail);
	}

	beforeEach(async () => {
		// Earlier cases persist a review selection under the same proposal id.
		window.localStorage.clear();
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		teamsChannelApprove.mockReset();
		slackChannelApprove.mockReset();
		teamsChatApprove.mockReset();
		backlogApplyChanges.mockReset();
		backlogApplyChanges.mockResolvedValue({
			workflowId: "apply-1",
			message: "started",
		});
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
		const { toast } = await import("sonner");
		vi.mocked(toast.success).mockClear();
	});

	it("badges the batch and heads the inbox with its own source", async () => {
		listWith(recommendationDetail());
		renderInbox();
		expect(
			await screen.findByText("Recommended from project context"),
		).toBeInTheDocument();
		expect(screen.getByText("From project context")).toBeInTheDocument();
	});

	it("accepts through backlog.applyChanges with the proposal id, never a channel approve", async () => {
		listWith(recommendationDetail());
		const { client } = renderInbox({
			hasPMTool: true,
			pmToolName: "Fizzy",
			pmConfig: PM_CONFIG,
		});
		const invalidate = vi.spyOn(client, "invalidateQueries");

		(
			await screen.findByText(/Recommended features for the Roadmap/)
		).click();
		(await screen.findByRole("button", { name: /^Approve all/ })).click();

		await waitFor(() =>
			expect(backlogApplyChanges).toHaveBeenCalledTimes(1),
		);
		const call = backlogApplyChanges.mock.calls[0]?.[0] as Record<
			string,
			unknown
		>;
		// Each item's sync switch is on by default, so the accept syncs, with
		// the PM target.
		expect(call).toMatchObject({
			projectId: PROJECT_ID,
			proposalId: PROPOSAL_ID,
			syncToPM: true,
			pmConfig: PM_CONFIG,
		});
		expect(teamsChannelApprove).not.toHaveBeenCalled();
		expect(slackChannelApprove).not.toHaveBeenCalled();
		expect(teamsChatApprove).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(invalidate).toHaveBeenCalledWith({
				queryKey: ["capability-gates"],
			}),
		);
	});

	it("refreshes the Roadmap gates again once the accepted batch leaves APPLYING", async () => {
		const detail = recommendationDetail();
		let watchedStatus = "APPLYING";
		pendingProposalsList.mockResolvedValue([detail]);
		pendingProposalsGet.mockImplementation(async () => detail);
		const { client } = renderInbox();
		const invalidate = vi.spyOn(client, "invalidateQueries");
		const gateInvalidations = () =>
			invalidate.mock.calls.filter(
				([filters]) => filters?.queryKey?.[0] === "capability-gates",
			).length;

		(
			await screen.findByText(/Recommended features for the Roadmap/)
		).click();
		await screen.findByRole("button", { name: /^Approve all/ });
		// The status read before the accept sees the batch in review; from
		// its dispatch on, the batch is applying.
		let getCallsAtDispatch = -1;
		backlogApplyChanges.mockImplementation(async () => {
			getCallsAtDispatch = pendingProposalsGet.mock.calls.length;
			pendingProposalsGet.mockImplementation(async () => ({
				...detail,
				status: watchedStatus,
			}));
			return { workflowId: "apply-1", message: "started" };
		});
		screen.getByRole("button", { name: /^Approve all/ }).click();

		// Dispatch refreshes once; the watch then sees the apply still running.
		await waitFor(() =>
			expect(backlogApplyChanges).toHaveBeenCalledTimes(1),
		);
		await waitFor(() =>
			expect(pendingProposalsGet.mock.calls.length).toBeGreaterThan(
				getCallsAtDispatch,
			),
		);
		await waitFor(() => expect(gateInvalidations()).toBe(1));
		const storiesBeforeFinish = invalidate.mock.calls.filter(
			([filters]) => filters?.queryKey?.[0] === "stories-list",
		).length;

		watchedStatus = "APPLIED";
		await client.refetchQueries({
			queryKey: ["teams-channel-monitor-pending-proposal-apply-watch"],
		});

		await waitFor(() => expect(gateInvalidations()).toBe(2));
		expect(
			invalidate.mock.calls.filter(
				([filters]) => filters?.queryKey?.[0] === "stories-list",
			).length,
		).toBeGreaterThan(storiesBeforeFinish);
	});

	it("honours turning PM sync off for every item, without the PM target", async () => {
		listWith(recommendationDetail());
		renderInbox({
			hasPMTool: true,
			pmToolName: "Fizzy",
			pmConfig: PM_CONFIG,
		});

		(
			await screen.findByText(/Recommended features for the Roadmap/)
		).click();
		const bulkSwitch = await screen.findByRole("switch", {
			name: "Sync approved items to Fizzy",
		});
		fireEvent.click(bulkSwitch);
		await waitFor(() => expect(bulkSwitch).not.toBeChecked());
		(await screen.findByRole("button", { name: /^Approve all/ })).click();

		await waitFor(() =>
			expect(backlogApplyChanges).toHaveBeenCalledTimes(1),
		);
		const call = backlogApplyChanges.mock.calls[0]?.[0] as Record<
			string,
			unknown
		>;
		expect(call).toMatchObject({
			syncToPM: false,
			approvedChangeIndexes: [0, 1],
			pmSyncOverrides: { 0: { skip: true }, 1: { skip: true } },
		});
		expect(call.pmConfig).toBeUndefined();
	});

	it("skips only the item whose switch is off, keeping the PM target for the rest", async () => {
		listWith(recommendationDetail());
		renderInbox({
			hasPMTool: true,
			pmToolName: "Fizzy",
			pmConfig: PM_CONFIG,
		});

		(
			await screen.findByText(/Recommended features for the Roadmap/)
		).click();
		const csvSwitch = await screen.findByRole("switch", {
			name: "Sync Export to CSV to Fizzy when approved",
		});
		fireEvent.click(csvSwitch);
		await waitFor(() => expect(csvSwitch).not.toBeChecked());
		expect(
			screen.getByRole("switch", {
				name: "Sync approved items to Fizzy (1 of 2 items)",
			}),
		).toBeInTheDocument();
		(await screen.findByRole("button", { name: /^Approve all/ })).click();

		await waitFor(() =>
			expect(backlogApplyChanges).toHaveBeenCalledTimes(1),
		);
		expect(backlogApplyChanges).toHaveBeenCalledWith(
			expect.objectContaining({
				syncToPM: true,
				pmConfig: PM_CONFIG,
				approvedChangeIndexes: [0, 1],
				pmSyncOverrides: { 1: { skip: true } },
			}),
		);
	});

	it("keeps a scope document Fabric-only whatever the switch says", async () => {
		const detail = {
			...makeDetail({ source: "SCOPE_DOCUMENT" }),
			summary: "Extracted from the scope document",
		};
		pendingProposalsList.mockResolvedValue([detail]);
		pendingProposalsGet.mockResolvedValue(detail);
		renderInbox({
			hasPMTool: true,
			pmToolName: "Fizzy",
			pmConfig: PM_CONFIG,
		});

		(await screen.findByText(/Extracted from the scope document/)).click();
		// The scope-document door never syncs, so no sync choice is offered.
		(await screen.findByRole("button", { name: /^Approve all/ })).click();
		expect(screen.queryByRole("switch")).not.toBeInTheDocument();

		await waitFor(() =>
			expect(backlogApplyChanges).toHaveBeenCalledTimes(1),
		);
		const call = backlogApplyChanges.mock.calls[0]?.[0] as Record<
			string,
			unknown
		>;
		expect(call.syncToPM).toBe(false);
		expect(call.pmConfig).toBeUndefined();
	});

	it.each([false, true])(
		"with the AI-recommended lifecycle %s, the dispatch toast does not yet talk about the AI Recommended label",
		async (aiRecommendedLifecycleEnabled) => {
			listWith(recommendationDetail());
			renderInbox({ aiRecommendedLifecycleEnabled });

			(
				await screen.findByText(/Recommended features for the Roadmap/)
			).click();
			(
				await screen.findByRole("button", { name: /^Approve all/ })
			).click();

			const { toast } = await import("sonner");
			await waitFor(() =>
				expect(toast.success).toHaveBeenCalledWith(
					"Recommendations accepted",
					expect.anything(),
				),
			);
			const description = (
				vi.mocked(toast.success).mock.calls.at(-1)?.[1] as {
					description: string;
				}
			).description;
			expect(description).toContain(
				"any you didn't accept stay in the inbox",
			);
			expect(description).not.toContain("Remove AI Recommended Items");
		},
	);

	/**
	 * Accepts the open batch, lets the watch see it still APPLYING, then
	 * finishes the apply with `finishedAs`.
	 */
	async function acceptAndFinish(
		finishedAs: Record<string, unknown>,
		options: { aiRecommendedLifecycleEnabled?: boolean } = {},
	) {
		const detail = recommendationDetail();
		pendingProposalsList.mockResolvedValue([detail]);
		pendingProposalsGet.mockImplementation(async () => detail);
		const { client } = renderInbox(options);
		(
			await screen.findByText(/Recommended features for the Roadmap/)
		).click();
		await screen.findByRole("button", { name: /^Approve all/ });
		// The status read before the accept sees the batch in review; from
		// its dispatch on, the batch is applying.
		let getCallsAtDispatch = -1;
		backlogApplyChanges.mockImplementation(async () => {
			getCallsAtDispatch = pendingProposalsGet.mock.calls.length;
			pendingProposalsGet.mockImplementation(async () => ({
				...detail,
				status: "APPLYING",
			}));
			return { workflowId: "apply-1", message: "started" };
		});
		screen.getByRole("button", { name: /^Approve all/ }).click();
		await waitFor(() =>
			expect(backlogApplyChanges).toHaveBeenCalledTimes(1),
		);
		await waitFor(() =>
			expect(pendingProposalsGet.mock.calls.length).toBeGreaterThan(
				getCallsAtDispatch,
			),
		);
		const { toast } = await import("sonner");
		// Settled = the watch on this proposal id is gone (an idle, disabled
		// watch keyed on null stays in the cache).
		const settles = () =>
			client
				.getQueryCache()
				.findAll({
					queryKey: [
						"teams-channel-monitor-pending-proposal-apply-watch",
					],
				})
				.every((query) => query.queryKey[3] === null);

		pendingProposalsGet.mockImplementation(async () => ({
			...detail,
			...finishedAs,
		}));
		await client.refetchQueries({
			queryKey: ["teams-channel-monitor-pending-proposal-apply-watch"],
		});
		await waitFor(() => expect(settles()).toBe(true));
		return vi.mocked(toast.success);
	}

	it("tells the reviewer about the AI Recommended label once the apply finishes, for 12s", async () => {
		const success = await acceptAndFinish(
			{
				status: "APPLIED",
				appliedChangeIndexes: [0, 1],
				createdChangeIndexes: [0, 1],
			},
			{ aiRecommendedLifecycleEnabled: true },
		);
		// The echo translator returns keys: acceptedNotice.title / .body.
		const notices = success.mock.calls.filter(
			([title]) => title === "title",
		);
		expect(notices).toHaveLength(1);
		expect(notices[0]?.[1]).toEqual({
			description: "body",
			duration: 12_000,
		});
	});

	it("says nothing about the label when the finished apply created nothing", async () => {
		const success = await acceptAndFinish(
			{
				status: "APPLIED",
				appliedChangeIndexes: [0, 1],
				createdChangeIndexes: [],
			},
			{ aiRecommendedLifecycleEnabled: true },
		);
		expect(success.mock.calls.some(([title]) => title === "title")).toBe(
			false,
		);
	});

	it("keeps the post-accept notice off without the AI-recommended lifecycle", async () => {
		const success = await acceptAndFinish({
			status: "APPLIED",
			appliedChangeIndexes: [0, 1],
			createdChangeIndexes: [0, 1],
		});
		expect(success.mock.calls.some(([title]) => title === "title")).toBe(
			false,
		);
	});

	it("shows a duplicate-skipped candidate as already on the Roadmap, not accepted", async () => {
		listWith(
			recommendationDetail({
				appliedChangeIndexes: [0, 1],
				createdChangeIndexes: [0],
			}),
		);
		renderInbox();

		(
			await screen.findByText(/Recommended features for the Roadmap/)
		).click();

		expect(
			await screen.findByText(
				"1 of 2 accepted · 1 skipped, already on the Roadmap",
			),
		).toBeInTheDocument();
		expect(screen.getByText("Accepted")).toBeInTheDocument();
		expect(screen.getByText("Already on Roadmap")).toBeInTheDocument();
		expect(screen.queryByRole("checkbox")).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Approve Saved searches" }),
		).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Approve Export to CSV" }),
		).toBeNull();
		expect(
			screen.getByRole("button", {
				name: "Approve all 0 open items in this proposal",
			}),
		).toBeDisabled();
	});

	it("locks what was already accepted and explains a partly failed accept", async () => {
		listWith(
			recommendationDetail({
				appliedChangeIndexes: [0],
				errorMessage: "The feature specification prompt timed out.",
			}),
		);
		renderInbox();

		(
			await screen.findByText(/Recommended features for the Roadmap/)
		).click();

		expect(await screen.findByText("1 of 2 accepted")).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Some features from your last accept weren't created: The feature specification prompt timed out. They are still open below — accept them again.",
		);
		expect(screen.getByText("Accepted")).toBeInTheDocument();
		expect(screen.queryByRole("checkbox")).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Approve Saved searches" }),
		).toBeNull();
		expect(screen.queryByRole("radiogroup")).toBeNull();
		expect(
			screen.queryByText(/switch it between Bug and Feature/),
		).toBeNull();

		(
			await screen.findByRole("button", {
				name: "Approve all 1 open items in this proposal",
			})
		).click();
		await waitFor(() =>
			expect(backlogApplyChanges).toHaveBeenCalledTimes(1),
		);
		const approved = (
			backlogApplyChanges.mock.calls[0]?.[0] as {
				approvedChanges: Array<{ title: { to: string } }>;
			}
		).approvedChanges;
		expect(approved.map((c) => c.title.to)).toEqual(["Export to CSV"]);
	});
});

describe("PendingBacklogProposalsInbox — review status defaults", () => {
	it.each(["APPROVED", "APPLYING"] as const)(
		"fetches %s in the Applying group's own page and renders it",
		async (status) => {
			pendingProposalsList.mockReset();
			pendingProposalsList.mockResolvedValue([
				makeListRow({
					status,
					summary: "Example in-flight proposal",
				}),
			]);
			renderInbox();
			expect(await screen.findByText("Applying (1)")).toBeInTheDocument();
			expect(
				screen.getByText("Applying", { exact: true }),
			).toBeInTheDocument();
			expect(
				screen.getByText("Example in-flight proposal"),
			).toBeInTheDocument();
			for (const group of [
				["PENDING"],
				["APPROVED", "APPLYING"],
				["FAILED"],
			]) {
				expect(pendingProposalsList).toHaveBeenCalledWith({
					projectId: PROJECT_ID,
					organizationId: null,
					status: group,
					cursor: undefined,
					query: undefined,
				});
			}
			expect(pendingProposalsList).not.toHaveBeenCalledWith(
				expect.objectContaining({ status: ["BACKLOG"] }),
			);
		},
	);
});

describe("PendingBacklogProposalsInbox — paged groups", () => {
	it("counts every proposal of a group and loads the rest on demand", async () => {
		pendingProposalsList.mockReset();
		pendingProposalsList.mockResolvedValue([
			...Array.from({ length: 60 }, (_, index) =>
				makeListRow({
					id: `proposal_pending_${index}`,
					summary: `Pending proposal ${index}`,
				}),
			),
			makeListRow({
				id: "proposal_failed_oldest",
				status: "FAILED",
				summary: "Oldest failed proposal",
			}),
		]);
		renderInbox();

		expect(await screen.findByText("Pending (60)")).toBeInTheDocument();
		// The Failed group pages on its own: its row shows on open, however
		// many newer Pending proposals there are.
		expect(screen.getByText("Failed (1)")).toBeInTheDocument();
		expect(screen.getByText("Oldest failed proposal")).toBeInTheDocument();
		expect(screen.getByText("Pending proposal 49")).toBeInTheDocument();
		expect(
			screen.queryByText("Pending proposal 50"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", {
				name: "Load more failed proposals",
			}),
		).not.toBeInTheDocument();

		fireEvent.click(
			screen.getByRole("button", { name: "Load more pending proposals" }),
		);

		expect(
			await screen.findByText("Pending proposal 59"),
		).toBeInTheDocument();
		expect(pendingProposalsList).toHaveBeenCalledWith(
			expect.objectContaining({ status: ["PENDING"], cursor: "50" }),
		);
		expect(
			screen.queryByRole("button", {
				name: "Load more pending proposals",
			}),
		).not.toBeInTheDocument();
		expect(screen.getByText("Pending (60)")).toBeInTheDocument();
	});
});

describe("PendingBacklogProposalsInbox — Decision Replay timeline", () => {
	it("opens the timeline for the selected inbox proposal without changing its actions", async () => {
		replay.enabled = true;
		window.localStorage.removeItem(
			`fabric.backlog-change-proposal.review-state.proposal:${PROPOSAL_ID}`,
		);
		pendingProposalsList.mockReset();
		pendingProposalsGet.mockReset();
		draftsList.mockReset();
		draftsList.mockResolvedValue({ drafts: [] });
		storiesCheckPmSyncConflicts.mockReset();
		storiesCheckPmSyncConflicts.mockResolvedValue({ results: [] });
		pendingProposalsList.mockResolvedValue([makeListRow()]);
		pendingProposalsGet.mockResolvedValue(makeDetail());
		renderInbox();
		fireEvent.click(
			await screen.findByText("Captured from a Slack thread"),
		);
		const trigger = await screen.findByRole("button", { name: "Timeline" });
		expect(replay.timeline).not.toHaveBeenCalled();
		fireEvent.click(trigger);
		expect(
			await screen.findByText(/No history captured yet/),
		).toBeInTheDocument();
		expect(replay.timeline).toHaveBeenCalledWith(
			{ projectId: PROJECT_ID, proposalId: PROPOSAL_ID },
			expect.anything(),
		);
		expect(
			screen.getByRole("button", {
				name: "Approve all 1 open items in this proposal",
			}),
		).toBeInTheDocument();
	});
});
