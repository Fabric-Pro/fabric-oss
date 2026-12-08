import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listFn = vi.fn();
const githubStatusFn = vi.fn();
const gitlabStatusFn = vi.fn();
const githubStartFn = vi.fn();
const updateDescriptionFn = vi.fn();
const reconnectBitbucketFn = vi.fn();
const bitbucketListReposFn = vi.fn();

vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => false,
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			repositoryIntegrations: {
				list: (...a: unknown[]) => listFn(...a),
				updateBranch: vi.fn().mockResolvedValue({}),
				updateDescription: (...a: unknown[]) =>
					updateDescriptionFn(...a),
				reconnectBitbucket: (...a: unknown[]) =>
					reconnectBitbucketFn(...a),
			},
			github: {
				listRepos: vi.fn().mockResolvedValue({ configured: false }),
			},
			bitbucket: {
				listRepos: (...a: unknown[]) => bitbucketListReposFn(...a),
			},
			ragSettings: { update: vi.fn().mockResolvedValue({}) },
		},
		integrations: {
			github: {
				status: (...a: unknown[]) => githubStatusFn(...a),
				start: (...a: unknown[]) => githubStartFn(...a),
			},
			gitlab: { status: (...a: unknown[]) => gitlabStatusFn(...a) },
		},
	},
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			get: { queryKey: () => ["projects", "get"] },
			ragSettings: {
				get: {
					queryOptions: (opts: { input: unknown }) => ({
						queryKey: ["rag-settings", opts?.input],
						queryFn: async () => ({
							settings: {
								codeSearchMode: "OFF",
							},
						}),
					}),
				},
			},
		},
		agents: {
			codeIndex: {
				status: {
					queryOptions: (opts: { input: unknown }) => ({
						queryKey: ["code-index-status", opts?.input],
						queryFn: async () => ({
							status: "MISSING",
							indexedAt: null,
							filesIndexed: 0,
							chunksCreated: 0,
							error: null,
						}),
					}),
				},
			},
		},
	},
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	// The row now shows Job Hub progress, whose query resolves the active
	// org through this hook.
	useOrganizationId: () => "org-1",
	useContextPath: () => "/app/members",
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ProjectRepositoryIntegrationSettings } from "../ProjectRepositoryIntegrationSettings";

const project = {
	id: "proj-1",
	organizationId: null,
	canEditSettings: true,
	repositoryUrl: null,
	repositoryOwner: null,
	repositoryName: null,
	repositoryIntegrations: [],
} as unknown as React.ComponentProps<
	typeof ProjectRepositoryIntegrationSettings
>["project"];

beforeEach(() => {
	listFn.mockReset();
	githubStartFn.mockReset();
	githubStatusFn.mockResolvedValue({ connected: false });
	gitlabStatusFn.mockResolvedValue({ connected: false });
	githubStartFn.mockResolvedValue({
		authorizationUrl: "https://github.test/oauth",
	});
	listFn.mockResolvedValue({
		integrations: [
			{
				id: "int-1",
				provider: "GITHUB",
				authMethod: "OAUTH",
				repositoryUrl: "https://github.com/acme/app",
				repositoryOwner: "acme",
				repositoryName: "app",
				defaultBranch: "develop",
				status: "TOKEN_EXPIRED",
			},
		],
	});
	vi.stubGlobal("open", vi.fn());
});

function renderSettings(
	projectOverride: React.ComponentProps<
		typeof ProjectRepositoryIntegrationSettings
	>["project"] = project,
) {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	render(
		<QueryClientProvider client={queryClient}>
			<ProjectRepositoryIntegrationSettings project={projectOverride} />
		</QueryClientProvider>,
	);
}

describe("ProjectRepositoryIntegrationSettings — Reconnect preserves config", () => {
	it("Reconnect re-runs github.start with the row's existing defaultBranch", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderSettings();

		await user.click(
			await screen.findByRole("button", { name: /manage acme\/app/i }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: /reconnect/i }),
		);

		await waitFor(() => expect(githubStartFn).toHaveBeenCalledTimes(1));
		expect(githubStartFn).toHaveBeenCalledWith(
			expect.objectContaining({
				targetType: "project",
				projectId: "proj-1",
				repositoryOwner: "acme",
				repositoryName: "app",
				defaultBranch: "develop",
				// Regression guard (#1822): returnUrl must be a same-origin RELATIVE
				// path, never an absolute URL, or github.start rejects it with
				// "Input validation failed" and reconnect breaks.
				returnUrl: expect.stringMatching(/^\/(?!\/)/),
			}),
		);
	});

	it("Edit branch opens the dialog pre-populated with the current branch", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderSettings();

		await user.click(
			await screen.findByRole("button", { name: /manage acme\/app/i }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: /edit branch/i }),
		);

		expect(await screen.findByLabelText(/monitored branch/i)).toHaveValue(
			"develop",
		);
	});

	// Regression (Codex review): when the canonical list query is unavailable, rows
	// render from project.repositoryIntegrations — a payload shape that lacks
	// defaultBranch. Edit/Reconnect MUST be hidden for such rows so we can never
	// silently reset the monitored branch to "main" (FR-5). Disconnect stays.
	it("hides Reconnect and Edit for a fallback row that has no defaultBranch", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		// Canonical list is down — component falls back to project.repositoryIntegrations.
		listFn.mockRejectedValue(new Error("list down"));
		const fallbackProject = {
			id: "proj-1",
			organizationId: null,
			canEditSettings: true,
			repositoryUrl: null,
			repositoryOwner: null,
			repositoryName: null,
			repositoryIntegrations: [
				{
					id: "int-1",
					status: "TOKEN_EXPIRED",
					provider: "GITHUB",
					repositoryOwner: "acme",
					repositoryName: "app",
					// NOTE: no defaultBranch — this is the bug-triggering shape.
				},
			],
		} as unknown as React.ComponentProps<
			typeof ProjectRepositoryIntegrationSettings
		>["project"];

		renderSettings(fallbackProject);

		await user.click(
			await screen.findByRole("button", { name: /manage acme\/app/i }),
		);

		expect(
			screen.queryByRole("menuitem", { name: /reconnect/i }),
		).toBeNull();
		expect(
			screen.queryByRole("menuitem", { name: /edit branch/i }),
		).toBeNull();
		expect(
			screen.getByRole("menuitem", { name: /disconnect/i }),
		).toBeInTheDocument();
	});

	it("shows Edit Tag on a legacy GitHub placeholder row and saves via github.start with roleTag", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		listFn.mockResolvedValue({ integrations: [] });
		const legacyGitHubProject = {
			...project,
			repositoryUrl: "https://github.com/example-org/legacy-app",
			repositoryOwner: "example-org",
			repositoryName: "legacy-app",
		} as unknown as React.ComponentProps<
			typeof ProjectRepositoryIntegrationSettings
		>["project"];

		renderSettings(legacyGitHubProject);

		const editTagBtn = await screen.findByRole("button", {
			name: /edit tag/i,
		});
		await user.click(editTagBtn);

		const input = screen.getByPlaceholderText(/role tag/i);
		await user.clear(input);
		await user.type(input, "Legacy");
		await user.click(screen.getByRole("button", { name: /^save$/i }));

		await waitFor(() => {
			expect(githubStartFn).toHaveBeenCalledWith(
				expect.objectContaining({
					projectId: "proj-1",
					repositoryOwner: "example-org",
					repositoryName: "legacy-app",
					roleTag: "Legacy",
				}),
			);
		});
	});

	it("hides Edit Tag on a legacy Azure DevOps placeholder row", async () => {
		listFn.mockResolvedValue({ integrations: [] });
		const legacyAdoProject = {
			...project,
			repositoryUrl: "https://dev.azure.com/example-org/Proj/_git/repo",
			repositoryOwner: "example-org",
			repositoryName: "repo",
		} as unknown as React.ComponentProps<
			typeof ProjectRepositoryIntegrationSettings
		>["project"];

		renderSettings(legacyAdoProject);

		await screen.findByText(/example-org\/repo/i);
		expect(screen.queryByRole("button", { name: /edit tag/i })).toBeNull();
		expect(
			screen.queryByRole("button", { name: /edit description/i }),
		).toBeNull();
	});

	it("shows Edit Description on connected rows, displays character counter, and saves via updateDescription", async () => {
		updateDescriptionFn.mockReset();
		updateDescriptionFn.mockResolvedValue({
			integration: { id: "int-1", description: "Checkout API service" },
		});
		listFn.mockResolvedValue({
			integrations: [
				{
					id: "int-1",
					provider: "GITHUB",
					authMethod: "OAUTH",
					repositoryOwner: "example-org",
					repositoryName: "checkout",
					defaultBranch: "main",
					status: "ACTIVE",
					roleTag: "Checkout",
					description: "Old checkout",
				},
			],
		});

		const user = userEvent.setup();
		renderSettings();

		expect(await screen.findByText("Old checkout")).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", { name: /edit description/i }),
		);

		const input = screen.getByLabelText(
			"Description for example-org/checkout",
		);
		expect(screen.getByText("12/200")).toBeInTheDocument();

		await user.clear(input);
		await user.type(input, "Checkout API service");
		expect(screen.getByText("20/200")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /^save$/i }));

		await waitFor(() => {
			expect(updateDescriptionFn).toHaveBeenCalledWith(
				expect.objectContaining({
					projectId: "proj-1",
					integrationId: "int-1",
					description: "Checkout API service",
					expectedPreviousDescription: "Old checkout",
				}),
			);
		});
	});

	it("words the Bitbucket hint for saved credentials and rows no longer rechecked", async () => {
		const bitbucketRow = (id: string, extra: Record<string, unknown>) => ({
			id,
			provider: "BITBUCKET",
			authMethod: "PAT",
			repositoryOwner: "example-ws",
			repositoryName: id,
			defaultBranch: "main",
			...extra,
		});
		listFn.mockResolvedValue({
			integrations: [
				bitbucketRow("expired", { status: "TOKEN_EXPIRED" }),
				bitbucketRow("saved", {
					status: "TOKEN_EXPIRED",
					credentialId: "cred-1",
				}),
				bitbucketRow("no-access", { status: "REPO_UNAVAILABLE" }),
			],
		});
		renderSettings();

		expect(
			await screen.findByText(/example-ws\/expired/),
		).toBeInTheDocument();
		expect(
			screen.getAllByText(
				/The person who connected this repository needs to update/i,
			),
		).toHaveLength(2);
		expect(
			screen.getAllByText(
				/Update or replace the saved Bitbucket credential/i,
			),
		).toHaveLength(1);
		expect(
			screen.getAllByText(/Fabric checks again within 30 minutes/i),
		).toHaveLength(2);
	});

	it("shows the Bitbucket hint and Reconnect only on non-Active Bitbucket rows", async () => {
		listFn.mockResolvedValue({
			integrations: [
				{
					id: "int-bb-err",
					provider: "BITBUCKET",
					authMethod: "PAT",
					repositoryOwner: "example-ws",
					repositoryName: "broken-repo",
					defaultBranch: "main",
					status: "ERROR",
				},
				{
					id: "int-bb-ok",
					provider: "BITBUCKET",
					authMethod: "PAT",
					repositoryOwner: "example-ws",
					repositoryName: "healthy-repo",
					defaultBranch: "main",
					status: "ACTIVE",
				},
			],
		});

		const user = userEvent.setup();
		renderSettings();

		expect(
			await screen.findByText(/example-ws\/broken-repo/),
		).toBeInTheDocument();
		expect(
			screen.getAllByText(
				/The person who connected this repository needs to update/i,
			),
		).toHaveLength(1);

		const menuTriggers = screen.getAllByRole("button", {
			name: /manage example-ws\//i,
		});
		// First row (ERROR) has Reconnect
		await user.click(menuTriggers[0]);
		expect(
			await screen.findByRole("menuitem", { name: /^reconnect$/i }),
		).toBeInTheDocument();
		await user.keyboard("{Escape}");

		// Second row (ACTIVE) does not have Reconnect
		await user.click(menuTriggers[1]);
		expect(
			screen.queryByRole("menuitem", { name: /^reconnect$/i }),
		).not.toBeInTheDocument();
	});

	it("reconnects a Bitbucket repository with the caller's connection and shows a refusal", async () => {
		listFn.mockResolvedValue({
			integrations: [
				{
					id: "int-bb-err",
					provider: "BITBUCKET",
					authMethod: "PAT",
					repositoryOwner: "example-ws",
					repositoryName: "broken-repo",
					defaultBranch: "main",
					status: "TOKEN_EXPIRED",
				},
			],
		});
		reconnectBitbucketFn
			.mockRejectedValueOnce(
				new Error(
					"Your Bitbucket connection can't read this repository.",
				),
			)
			.mockResolvedValueOnce({
				integration: { id: "int-bb-err", status: "ACTIVE" },
			});
		const user = userEvent.setup();
		renderSettings();

		await user.click(
			await screen.findByRole("button", {
				name: /manage example-ws\/broken-repo/i,
			}),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: /^reconnect$/i }),
		);
		expect(
			await screen.findByText(/will use the Bitbucket connection/i),
		).toBeInTheDocument();
		expect(
			screen.queryByText(/stops using its chosen saved credential/i),
		).not.toBeInTheDocument();
		const confirm = screen.getByRole("button", {
			name: /use bitbucket connection/i,
		});

		await user.click(confirm);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"can't read this repository",
		);
		await user.click(confirm);
		await waitFor(() =>
			expect(
				screen.queryByText(/will use the Bitbucket connection/i),
			).not.toBeInTheDocument(),
		);
		expect(reconnectBitbucketFn).toHaveBeenCalledTimes(2);
		expect(reconnectBitbucketFn).toHaveBeenLastCalledWith({
			projectId: "proj-1",
			integrationId: "int-bb-err",
		});
	});

	it("offers Reconnect on a working repository with a saved credential and warns it is dropped", async () => {
		listFn.mockResolvedValue({
			integrations: [
				{
					id: "int-bb-saved",
					provider: "BITBUCKET",
					authMethod: "PAT",
					repositoryOwner: "example-ws",
					repositoryName: "saved-repo",
					defaultBranch: "main",
					status: "ACTIVE",
					credentialId: "cred-1",
				},
			],
		});
		const user = userEvent.setup();
		renderSettings();

		await user.click(
			await screen.findByRole("button", {
				name: /manage example-ws\/saved-repo/i,
			}),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: /^reconnect$/i }),
		);
		expect(
			await screen.findByText(/stops using its chosen saved credential/i),
		).toBeInTheDocument();
		expect(
			screen.queryByText(/Fabric checks again within 30 minutes/i),
		).not.toBeInTheDocument();
	});

	it.each([
		"https://bitbucket.org/example-ws/billing",
		"https://bitbucket.org/example-ws/billing.git",
		"https://bitbucket.org/example-ws/billing/src/main/src/?at=main#lines-2",
		"git@bitbucket.org:example-ws/billing.git",
	])(
		"opens the Bitbucket picker filtered to the pasted repository: %s",
		async (url) => {
			bitbucketListReposFn.mockResolvedValue({
				repos: [
					{
						workspace: "example-ws",
						slug: "billing",
						name: "Billing",
						fullName: "example-ws/billing",
						isPrivate: true,
						mainBranch: "main",
						url: "https://bitbucket.org/example-ws/billing",
					},
				],
			});
			const user = userEvent.setup();
			renderSettings();

			await user.click(
				await screen.findByRole("button", { name: /add repository/i }),
			);
			await user.type(
				await screen.findByPlaceholderText(
					"https://github.com/org/repo",
				),
				url,
			);
			await user.click(screen.getByRole("button", { name: "Add" }));
			expect(await screen.findByText("Billing")).toBeInTheDocument();
			expect(
				screen.getByPlaceholderText("Filter repositories..."),
			).toHaveValue("example-ws/billing");
		},
	);
});
