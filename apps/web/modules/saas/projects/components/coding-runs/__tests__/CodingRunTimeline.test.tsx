import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodingRunTimeline } from "../CodingRunTimeline";

const {
	mockGetCodingRun,
	mockSendFollowUp,
	mockRecover,
	mockPollLiveStatus,
	mockMessages,
} = vi.hoisted(() => ({
	mockPollLiveStatus: vi.fn(),
	mockMessages: vi.fn(),
	mockSendFollowUp: vi.fn(),
	mockRecover: vi.fn(),
	mockGetCodingRun: vi.fn(async () => ({
		id: "run_1",
		status: "RUNNING",
		executionChannel: "WORKSPACE_AGENTS",
		provider: "VIBE_WORKSPACE",
		externalUrl:
			"http://127.0.0.1:4242/projects/proj_1/issues/issue_1/workspaces/ws_1",
		externalStatus: "workspace_linked_to_vibe_issue",
		providerSessionId: "session_1",
		pullRequestUrl: null,
		pullRequestNumber: null,
		pullRequestBranch: null,
		repositoryOwner: "acme",
		repositoryName: "fabric",
		targetBranch: "main",
		workingDirectory: "/repo/fabric",
		providerMetadata: {
			remoteProjectId: "proj_1",
			remoteIssueId: "issue_1",
			issueLinkingStatus: "linked_remote_issue",
		},
		storyTask: {
			id: "task_1",
			identifier: "TASK-004",
			title: "Ship task-first focus styling",
		},
		events: [],
	})),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		codingRuns: {
			get: mockGetCodingRun,
			sendFollowUp: mockSendFollowUp,
			recover: mockRecover,
			pollLiveStatus: mockPollLiveStatus,
			messages: mockMessages,
		},
	},
}));

function renderWithQueryClient(ui: React.ReactElement) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={client}>{ui}</QueryClientProvider>,
	);
}

beforeEach(() => {
	mockSendFollowUp.mockReset();
	sessionStorage.clear();
});

describe("CodingRunTimeline", () => {
	it("shows a single review link for a completed Loop PR and an attempt history", async () => {
		const base = await mockGetCodingRun();
		const run = {
			...base,
			provider: "LOOP",
			organizationId: "org",
			projectId: "project",
			storyId: "story",
			loopRequirements: {
				state: "checked",
				changed: ["criteria"],
				restricted: false,
				references: [],
				missingDecision: false,
			},
			status: "COMPLETED",
			repositoryOwner: "acme",
			repositoryName: "app",
			pullRequestNumber: 7,
			pullRequestUrl: "https://github.com/acme/app/pull/7",
			providerMetadata: {
				loop: {
					state: "done",
					attempts: [
						{
							role: "builder",
							number: 2,
							state: "succeeded",
							durationMs: 3000,
							fallback: true,
						},
					],
				},
			},
		};
		await mockGetCodingRun.withImplementation(
			async () => run as unknown as typeof base,
			async () => {
				renderWithQueryClient(
					<CodingRunTimeline
						codingRunId="loop"
						organizationId="org"
					/>,
				);
				expect(
					(
						await screen.findByRole("link", {
							name: /Review PR #7/,
						})
					).getAttribute("href"),
				).toBe(run.pullRequestUrl);
				expect(screen.queryByText("View Pull Request")).toBeNull();
				expect(
					await screen.findByText("Requirements need review"),
				).toBeTruthy();
				expect(mockGetCodingRun).toHaveBeenCalledWith({
					id: run.id,
					organizationId: "org",
					requirementCheck: {
						projectId: "project",
						storyId: "story",
						sessionId: run.providerSessionId,
					},
				});
				expect(screen.getByText(/Builder · 2/)).toBeTruthy();
				expect(screen.getByText(/3s · fallback/)).toBeTruthy();
			},
		);
	});
	it("labels frozen recovery attempts as last seen", async () => {
		const base = await mockGetCodingRun();
		const run = {
			...base,
			status: "AWAITING_REVIEW",
			provider: "LOOP",
			events: [{ eventType: "cancellation_unknown" }],
			providerMetadata: {
				loop: {
					state: "planned",
					attempts: [
						{
							role: "builder",
							number: 1,
							state: "running",
							durationMs: 12000,
							fallback: false,
						},
					],
				},
			},
		};
		await mockGetCodingRun.withImplementation(
			async () => run as unknown as typeof base,
			async () => {
				renderWithQueryClient(
					<CodingRunTimeline codingRunId="frozen" />,
				);
				expect(
					await screen.findByText("Recovery required"),
				).toBeInTheDocument();
				expect(screen.getByText(/Last seen · running/)).toBeTruthy();
				expect(screen.queryByText("Building")).toBeNull();
			},
		);
	});
	it("keeps a remote done state distinct from portal delivery and ignores invalid history", async () => {
		const base = await mockGetCodingRun();
		await mockGetCodingRun.withImplementation(
			async () => ({
				...base,
				status: "AWAITING_REVIEW",
				provider: "LOOP",
				providerMetadata: {
					loop: {
						state: "done",
						attempts: [null, { role: "garbage" }],
					},
				},
			}),
			async () => {
				renderWithQueryClient(
					<CodingRunTimeline codingRunId="proof" />,
				);
				expect(
					await screen.findByText("Awaiting delivery proof"),
				).toBeInTheDocument();
				expect(screen.queryByText(/Recent agent attempts/)).toBeNull();
			},
		);
	});
	it("shows no evidence for a Loop run on another member's private server", async () => {
		const base = await mockGetCodingRun();
		const evidence = {
			v: 1,
			criteria: [],
			findings: [],
			checks: [],
			summary: { verified: 1, total: 1 },
		};
		await mockGetCodingRun.withImplementation(
			async () => ({
				...base,
				provider: "LOOP",
				loopEvidence: evidence,
				providerMetadata: {
					executionRuntime: "fabric-loop",
					privateSession: true,
				},
			}),
			async () => {
				renderWithQueryClient(
					<CodingRunTimeline
						codingRunId="example-private-loop-run"
						organizationId="example-org"
					/>,
				);
				expect(
					await screen.findByText("privateSession"),
				).toBeInTheDocument();
				expect(
					screen.queryByLabelText("Run history"),
				).not.toBeInTheDocument();
				expect(
					screen.queryByText(/criteria verified/),
				).not.toBeInTheDocument();
			},
		);
	});

	it("shows project progress without offering controls or native access to another developer's private session", async () => {
		const base = await mockGetCodingRun();
		await mockGetCodingRun.withImplementation(
			async () => ({
				...base,
				provider: "BACKGROUND_AGENTS",
				externalUrl: null,
				providerSessionId: null,
				providerMetadata: {
					executionRuntime: "fabric-agent-server",
					privateSession: true,
				},
			}),
			async () => {
				renderWithQueryClient(
					<CodingRunTimeline
						codingRunId="example-private-run"
						organizationId="example-org"
						onCancel={vi.fn()}
					/>,
				);
				expect(
					await screen.findByText("privateSession"),
				).toBeInTheDocument();
				expect(
					screen.queryByRole("button", { name: "Cancel Session" }),
				).not.toBeInTheDocument();
				expect(
					screen.queryByRole("link", {
						name: /Open in Fabric Agents/,
					}),
				).not.toBeInTheDocument();
			},
		);
	});
	it("emphasizes the primary task for task-scoped implementation sessions", async () => {
		renderWithQueryClient(
			<CodingRunTimeline codingRunId="run_1" organizationId="org_1" />,
		);

		expect(
			await screen.findByText("Primary task focus"),
		).toBeInTheDocument();
		expect(
			screen.getByText("TASK-004 · Ship task-first focus styling"),
		).toBeInTheDocument();
	});

	it("renders Open in Fabric Agents deep link and backend badge for BACKGROUND_AGENTS runs", async () => {
		mockGetCodingRun.mockResolvedValueOnce({
			id: "run_2",
			status: "RUNNING",
			executionChannel: "BACKGROUND_AGENTS",
			provider: "BACKGROUND_AGENTS",
			externalUrl:
				"fabricagents://workspace/example-desktop-workspace/allSessions/session/sess_99",
			externalStatus: "session_created",
			providerSessionId: "sess_99",
			pullRequestUrl: null,
			pullRequestNumber: null,
			pullRequestBranch: null,
			repositoryOwner: "acme",
			repositoryName: "fabric",
			targetBranch: "main",
			workingDirectory: "/tmp/worktree/sess_99",
			providerMetadata: {
				workspaceId: "ws_1",
				worktreePath: "/tmp/worktree/sess_99",
				branch: "feat/us-1",
				llmConnection: "claude-max",
			},
			storyTask: null,
			events: [],
		} as any);

		renderWithQueryClient(
			<CodingRunTimeline codingRunId="run_2" organizationId="org_1" />,
		);

		const openLink = await screen.findByRole("link", {
			name: /Open in Fabric Agents/i,
		});
		expect(openLink).toHaveAttribute(
			"href",
			"fabricagents://workspace/example-desktop-workspace/allSessions/session/sess_99",
		);
		expect(screen.getByText("Claude Max")).toBeInTheDocument();
		expect(screen.getByText("1. Worktree & session")).toBeInTheDocument();
		expect(screen.getByText("2. Implementing task")).toBeInTheDocument();
		expect(screen.getByText("/tmp/worktree/sess_99")).toBeInTheDocument();
	});

	it("surfaces execution failure details when a coding run fails", async () => {
		mockGetCodingRun.mockResolvedValueOnce({
			id: "run_3",
			status: "FAILED",
			executionChannel: "BACKGROUND_AGENTS",
			provider: "BACKGROUND_AGENTS",
			externalUrl:
				"fabric-agent://ws/my-workspace/allSessions/session/sess_100",
			externalStatus: "failed",
			providerSessionId: "sess_100",
			pullRequestUrl: null,
			pullRequestNumber: null,
			pullRequestBranch: null,
			repositoryOwner: "acme",
			repositoryName: "fabric",
			targetBranch: "main",
			workingDirectory: "/tmp/worktree/sess_100",
			providerMetadata: {
				workspaceId: "ws_1",
				worktreePath: "/tmp/worktree/sess_100",
				branch: "feat/us-2",
				llmConnection: "cursor-cli",
			},
			storyTask: null,
			events: [
				{
					id: "evt_1",
					eventType: "workflow_failed",
					payload: {
						error: "Base branch release/2026.10 was not found in repository acme/fabric",
					},
					createdAt: new Date().toISOString(),
				},
			],
		} as any);

		renderWithQueryClient(
			<CodingRunTimeline codingRunId="run_3" organizationId="org_1" />,
		);

		expect(
			await screen.findByText("Execution failure details"),
		).toBeInTheDocument();
		expect(
			screen.getAllByText(
				/Base branch release\/2026\.10 was not found in repository acme\/fabric/i,
			).length,
		).toBeGreaterThan(0);
		expect(screen.getByText("Cursor")).toBeInTheDocument();
	});
});

it("keeps the draft and request identity when a follow-up needs a retry", async () => {
	const base = await mockGetCodingRun();
	await mockGetCodingRun.withImplementation(
		async () => ({
			...base,
			provider: "BACKGROUND_AGENTS",
			status: "COMPLETED",
			providerMetadata: { executionRuntime: "fabric-agent-server" },
		}),
		async () => {
			mockSendFollowUp
				.mockRejectedValueOnce(new Error("Connection interrupted"))
				.mockResolvedValueOnce({
					sent: true,
					messageId: "example-message",
				});
			renderWithQueryClient(
				<CodingRunTimeline
					codingRunId="example-retry-run"
					organizationId="example-org"
				/>,
			);
			const draft = await screen.findByPlaceholderText(
				"Reply to the agent…",
			);
			fireEvent.change(draft, {
				target: { value: "Continue the implementation" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
			await waitFor(() =>
				expect(mockSendFollowUp).toHaveBeenCalledTimes(1),
			);
			await waitFor(() =>
				expect(
					screen.getByRole("button", { name: "Send reply" }),
				).not.toBeDisabled(),
			);
			expect(draft).toHaveValue("Continue the implementation");
			fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
			await waitFor(() =>
				expect(mockSendFollowUp).toHaveBeenCalledTimes(2),
			);
			expect(mockSendFollowUp.mock.calls[0][0].promptId).toBe(
				mockSendFollowUp.mock.calls[1][0].promptId,
			);
			await waitFor(() => expect(draft).toHaveValue(""));
		},
	);
});

it("does not guess a desktop or legacy HTTP link for a headless session", async () => {
	const base = await mockGetCodingRun();
	vi.stubEnv("NEXT_PUBLIC_BACKGROUND_AGENTS_URL", "https://example.com");
	try {
		await mockGetCodingRun.withImplementation(
			async () => ({
				...base,
				provider: "BACKGROUND_AGENTS",
				externalUrl: null,
			}),
			async () => {
				renderWithQueryClient(
					<CodingRunTimeline
						codingRunId="example-headless-run"
						organizationId="example-org"
					/>,
				);
				await screen.findByText("Primary task focus");
				expect(
					screen.queryByRole("link", {
						name: /Open in Fabric Agents/,
					}),
				).not.toBeInTheDocument();
			},
		);
	} finally {
		vi.unstubAllEnvs();
	}
});

it("retains the unresolved prompt identity after the dialog unmounts and reopens", async () => {
	const base = await mockGetCodingRun();
	await mockGetCodingRun.withImplementation(
		async () => ({
			...base,
			provider: "BACKGROUND_AGENTS",
			status: "COMPLETED",
			providerMetadata: { executionRuntime: "fabric-agent-server" },
		}),
		async () => {
			mockSendFollowUp
				.mockRejectedValueOnce(new Error("Response lost"))
				.mockResolvedValueOnce({ sent: true });
			const first = renderWithQueryClient(
				<CodingRunTimeline
					codingRunId="example-remount-run"
					organizationId="example-org"
				/>,
			);
			fireEvent.change(
				await screen.findByPlaceholderText("Reply to the agent…"),
				{ target: { value: "Continue" } },
			);
			fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
			await waitFor(() =>
				expect(mockSendFollowUp).toHaveBeenCalledTimes(1),
			);
			await waitFor(() =>
				expect(
					screen.getByRole("button", { name: "Send reply" }),
				).not.toBeDisabled(),
			);
			const requestId = mockSendFollowUp.mock.calls[0][0].promptId;
			first.unmount();
			renderWithQueryClient(
				<CodingRunTimeline
					codingRunId="example-remount-run"
					organizationId="example-org"
				/>,
			);
			fireEvent.change(
				await screen.findByPlaceholderText("Reply to the agent…"),
				{ target: { value: "Continue" } },
			);
			fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
			await waitFor(() =>
				expect(mockSendFollowUp).toHaveBeenCalledTimes(2),
			);
			expect(mockSendFollowUp.mock.calls[1][0].promptId).toBe(requestId);
			await waitFor(() =>
				expect(
					sessionStorage.getItem("coding-prompt:example-remount-run"),
				).toBeNull(),
			);
		},
	);
});

it("directs native checkpoints to the authenticated client without treating text as approval", async () => {
	const base = await mockGetCodingRun();
	await mockGetCodingRun.withImplementation(
		async () => ({
			...base,
			provider: "BACKGROUND_AGENTS",
			status: "AWAITING_REVIEW",
			providerMetadata: { executionRuntime: "fabric-agent-server" },
		}),
		async () => {
			renderWithQueryClient(
				<CodingRunTimeline
					codingRunId="example-checkpoint"
					organizationId="example-org"
				/>,
			);
			expect(
				await screen.findByText(
					/Sending a reply here does not approve them/,
				),
			).toBeInTheDocument();
			expect(
				screen.queryByPlaceholderText("Reply to the agent…"),
			).not.toBeInTheDocument();
		},
	);
});

it("offers explicit orphan-check recovery for ambiguous rows and frees the run through the API", async () => {
	const base = await mockGetCodingRun();
	await mockGetCodingRun.withImplementation(
		async () =>
			({
				...base,
				status: "AWAITING_REVIEW",
				events: [
					{
						id: "example-event",
						eventType: "cancellation_unknown",
						createdAt: new Date().toISOString(),
						payloadJson: {},
					},
				],
			}) as any,
		async () => {
			mockRecover.mockResolvedValue({ status: "failed" });
			renderWithQueryClient(
				<CodingRunTimeline
					codingRunId="example-run"
					organizationId="example-org"
				/>,
			);
			const button = await screen.findByRole("button", {
				name: "closeRun",
			});
			expect(button).toBeDisabled();
			fireEvent.click(
				screen.getByRole("checkbox", { name: "orphanCheck" }),
			);
			fireEvent.click(button);
			await waitFor(() =>
				expect(mockRecover).toHaveBeenCalledWith({
					id: "example-run",
					organizationId: "example-org",
					confirmOrphanCheck: true,
				}),
			);
		},
	);
});

it("keeps Cancel and the plan for a Loop run waiting on its plan, with no live poll or session pane", async () => {
	const base = await mockGetCodingRun();
	mockPollLiveStatus.mockReset();
	mockMessages.mockReset();
	await mockGetCodingRun.withImplementation(
		async () => ({
			...base,
			status: "AWAITING_APPROVAL",
			provider: "LOOP",
			externalUrl: null,
			externalStatus: "planned",
			providerSessionId: "example-item",
			workingDirectory: null,
			providerMetadata: {
				executionRuntime: "fabric-loop",
				executionTarget: { kind: "FABRIC_LOOP" },
				loop: {
					checkpoint: { id: "cp-1", stage: "plan" },
					parts: [{ title: "Add the CSV writer", criteria: [] }],
					fileScope: [],
					unreachable: false,
				},
			},
		}),
		async () => {
			renderWithQueryClient(
				<CodingRunTimeline
					codingRunId="example-loop-run"
					organizationId="example-org"
					onCancel={vi.fn()}
				/>,
			);
			expect(
				await screen.findByText("Add the CSV writer"),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Cancel Session" }),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: /approve plan/i }),
			).toBeInTheDocument();
			expect(mockPollLiveStatus).not.toHaveBeenCalled();
			expect(mockMessages).not.toHaveBeenCalled();
		},
	);
});
