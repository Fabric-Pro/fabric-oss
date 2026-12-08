import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

beforeAll(() => {
	if (typeof globalThis.ResizeObserver === "undefined") {
		class ResizeObserverPolyfill {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		}
		(
			globalThis as unknown as {
				ResizeObserver: typeof ResizeObserverPolyfill;
			}
		).ResizeObserver = ResizeObserverPolyfill;
	}
	if (typeof Element.prototype.hasPointerCapture === "undefined") {
		Element.prototype.hasPointerCapture = () => false;
	}
	if (typeof Element.prototype.scrollIntoView === "undefined") {
		Element.prototype.scrollIntoView = () => undefined;
	}
});

const { listReposMock, connectMock, toastWarningMock } = vi.hoisted(() => ({
	listReposMock: vi.fn(),
	connectMock: vi.fn(),
	toastWarningMock: vi.fn(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			bitbucket: {
				listRepos: (input: unknown) => listReposMock(input),
			},
			repositoryIntegrations: {
				connect: (input: unknown) => connectMock(input),
			},
		},
	},
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useContextPath: (path: string) => `/app/example-org/${path}`,
}));

vi.mock("sonner", () => ({
	toast: {
		warning: (...args: unknown[]) => toastWarningMock(...args),
	},
}));

import { BitbucketRepoPicker } from "../BitbucketRepoPicker";

const TWO_REPOS = {
	repos: [
		{
			workspace: "example-ws",
			slug: "web-app",
			name: "Web App",
			fullName: "example-ws/web-app",
			isPrivate: true,
			mainBranch: "main",
			url: "https://bitbucket.org/example-ws/web-app",
		},
		{
			workspace: "example-ws",
			slug: "api-service",
			name: "API Service",
			fullName: "example-ws/api-service",
			isPrivate: true,
			mainBranch: "main",
			url: "https://bitbucket.org/example-ws/api-service",
		},
	],
};

beforeEach(() => {
	vi.clearAllMocks();
	listReposMock.mockResolvedValue(TWO_REPOS);
	connectMock.mockResolvedValue({
		integration: { id: "int-1" },
		success: true,
	});
});

describe("BitbucketRepoPicker", () => {
	it("shows per-repo role tag and description fields only when repos are selected and submits each separately", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const onOpenChange = vi.fn();

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={onOpenChange}
				organizationId="org-1"
				projectId="proj-1"
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");
		expect(
			screen.queryByText("Role tags and descriptions"),
		).not.toBeInTheDocument();

		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.click(
			screen.getByRole("checkbox", {
				name: "Select example-ws/api-service",
			}),
		);

		const webTag = screen.getByLabelText("Role tag for example-ws/web-app");
		const apiTag = screen.getByLabelText(
			"Role tag for example-ws/api-service",
		);
		const webDesc = screen.getByLabelText(
			"Description for example-ws/web-app",
		);
		const apiDesc = screen.getByLabelText(
			"Description for example-ws/api-service",
		);

		await user.type(webTag, "Frontend");
		await user.type(apiTag, "Backend");
		await user.type(webDesc, "Customer web portal");
		await user.type(apiDesc, "Core REST API");

		await user.click(screen.getByRole("button", { name: /Add 2 Repos/i }));

		await waitFor(() => {
			expect(connectMock).toHaveBeenCalledTimes(2);
		});
		expect(connectMock).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				repositoryName: "web-app",
				roleTag: "Frontend",
				description: "Customer web portal",
			}),
		);
		expect(connectMock).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				repositoryName: "api-service",
				roleTag: "Backend",
				description: "Core REST API",
			}),
		);
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("disables Connect when two selected repos have the same role tag", async () => {
		const user = userEvent.setup();

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				projectId="proj-1"
				onConfirm={vi.fn()}
			/>,
		);

		await screen.findByText("Web App");

		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.click(
			screen.getByRole("checkbox", {
				name: "Select example-ws/api-service",
			}),
		);

		await user.type(
			screen.getByLabelText("Role tag for example-ws/web-app"),
			"SharedTag",
		);
		await user.type(
			screen.getByLabelText("Role tag for example-ws/api-service"),
			"sharedtag",
		);

		expect(
			screen.getByRole("button", { name: /Add 2 Repos/i }),
		).toBeDisabled();
		expect(
			screen.getAllByText("Already used by another repository"),
		).toHaveLength(2);
	});

	it("disables Connect when a role tag duplicates an existing project tag (otherTags)", async () => {
		const user = userEvent.setup();

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				projectId="proj-1"
				otherTags={["Legacy"]}
				onConfirm={vi.fn()}
			/>,
		);

		await screen.findByText("Web App");

		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.type(
			screen.getByLabelText("Role tag for example-ws/web-app"),
			"legacy",
		);

		expect(
			screen.getByRole("button", { name: /Add 1 Repo/i }),
		).toBeDisabled();
		expect(
			screen.getByText("Already used by another repository"),
		).toBeInTheDocument();
	});

	it("shows an error and stays open when connect returns a role-tag CONFLICT", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const onOpenChange = vi.fn();

		const conflictErr = Object.assign(
			new Error(
				'The role tag "Backend" is already assigned to example-ws/other',
			),
			{ code: "CONFLICT" },
		);
		connectMock.mockRejectedValueOnce(conflictErr);

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={onOpenChange}
				organizationId="org-1"
				projectId="proj-1"
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");

		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.type(
			screen.getByLabelText("Role tag for example-ws/web-app"),
			"Backend",
		);
		await user.click(screen.getByRole("button", { name: /Add 1 Repo/i }));

		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(
			/Could not connect: example-ws\/web-app.*already assigned to example-ws\/other/i,
		);
		expect(onConfirm).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
	});

	it("skips an already-connected CONFLICT and still closes", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const onOpenChange = vi.fn();

		const alreadyConnectedErr = Object.assign(
			new Error("Repository is already connected to this project"),
			{ code: "CONFLICT" },
		);
		connectMock.mockRejectedValueOnce(alreadyConnectedErr);

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={onOpenChange}
				organizationId="org-1"
				projectId="proj-1"
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");

		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.click(screen.getByRole("button", { name: /Add 1 Repo/i }));

		await waitFor(() => {
			expect(onConfirm).toHaveBeenCalledTimes(1);
		});
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(toastWarningMock).not.toHaveBeenCalled();
	});

	it("shows a warning toast and closes on partial failure", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const onOpenChange = vi.fn();

		connectMock
			.mockResolvedValueOnce({
				integration: { id: "int-1" },
				success: true,
			})
			.mockRejectedValueOnce(new Error("Bitbucket token invalid"));

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={onOpenChange}
				organizationId="org-1"
				projectId="proj-1"
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");

		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.click(
			screen.getByRole("checkbox", {
				name: "Select example-ws/api-service",
			}),
		);
		await user.click(screen.getByRole("button", { name: /Add 2 Repos/i }));

		await waitFor(() => {
			expect(toastWarningMock).toHaveBeenCalledWith(
				expect.stringContaining("example-ws/api-service"),
			);
		});
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("shows the Connect Bitbucket in Connections prompt when not connected", async () => {
		listReposMock.mockRejectedValueOnce(
			Object.assign(new Error("Connect Bitbucket in Connections"), {
				code: "NOT_FOUND",
			}),
		);

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				projectId="proj-1"
				onConfirm={vi.fn()}
			/>,
		);

		expect(
			await screen.findByText("Connect Bitbucket in Connections"),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: /Connect Bitbucket/i }),
		).toHaveAttribute(
			"href",
			"/app/example-org/settings/integrations/providers/BITBUCKET",
		);
	});

	it("opens on a pasted repository's workspace and can clear the filter", async () => {
		listReposMock.mockResolvedValue({
			repos: [
				...TWO_REPOS.repos,
				{
					workspace: "other-ws",
					slug: "tools",
					name: "Tools",
					fullName: "other-ws/tools",
					isPrivate: true,
					mainBranch: "main",
					url: "https://bitbucket.org/other-ws/tools",
				},
			],
		});
		const user = userEvent.setup();
		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				projectId="proj-1"
				initialSearchQuery="other-ws/tools"
				onConfirm={vi.fn()}
			/>,
		);

		expect(await screen.findByText("Tools")).toBeInTheDocument();
		expect(screen.queryByText("Web App")).not.toBeInTheDocument();

		const filter = screen.getByPlaceholderText("Filter repositories...");
		await user.clear(filter);
		await user.type(filter, "no-such-repo");
		expect(
			screen.getByText("No repositories match your filter"),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Clear filter" }));
		expect(filter).toHaveValue("");
		expect(filter).toHaveFocus();
		expect(screen.getByText("Tools")).toBeInTheDocument();
	});
});

describe("BitbucketRepoPicker — in the new-project wizard", () => {
	const WEB_APP = TWO_REPOS.repos[0];

	it("hands the choice back, with its tag and description, without connecting when there is no project yet", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const onOpenChange = vi.fn();

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={onOpenChange}
				organizationId="org-1"
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");
		expect(listReposMock).toHaveBeenCalledWith({
			organizationId: "org-1",
			projectId: undefined,
		});
		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.type(
			screen.getByLabelText("Role tag for example-ws/web-app"),
			"Frontend",
		);
		await user.type(
			screen.getByLabelText("Description for example-ws/web-app"),
			"Customer web portal",
		);
		await user.click(screen.getByRole("button", { name: /Add 1 Repo/i }));

		expect(connectMock).not.toHaveBeenCalled();
		expect(onConfirm).toHaveBeenCalledWith([
			{
				...WEB_APP,
				roleTag: "Frontend",
				repoDescription: "Customer web portal",
			},
		]);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("opens with the repositories chosen before still selected, with their tag and description", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				initialRepos={[
					{
						...WEB_APP,
						roleTag: "Frontend",
						repoDescription: "Portal",
					},
				]}
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");
		expect(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		).toBeChecked();
		const tag = screen.getByLabelText("Role tag for example-ws/web-app");
		expect(tag).toHaveValue("Frontend");
		expect(tag).not.toHaveAttribute("readonly");

		await user.click(screen.getByRole("button", { name: /Add 1 Repo/i }));

		expect(onConfirm).toHaveBeenCalledWith([
			{ ...WEB_APP, roleTag: "Frontend", repoDescription: "Portal" },
		]);
	});

	it("keeps what was chosen when the draft's project id arrives while open, and connects to it", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const { rerender } = render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");
		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.type(
			screen.getByLabelText("Role tag for example-ws/web-app"),
			"Frontend",
		);

		rerender(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				projectId="proj-draft"
				onConfirm={onConfirm}
			/>,
		);

		expect(listReposMock).toHaveBeenCalledTimes(1);
		expect(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		).toBeChecked();
		expect(
			screen.getByLabelText("Role tag for example-ws/web-app"),
		).toHaveValue("Frontend");

		await user.click(screen.getByRole("button", { name: /Add 1 Repo/i }));

		await waitFor(() => {
			expect(connectMock).toHaveBeenCalledWith(
				expect.objectContaining({
					projectId: "proj-draft",
					repositoryName: "web-app",
					roleTag: "Frontend",
				}),
			);
		});
		expect(onConfirm).toHaveBeenCalledTimes(1);
	});

	it("keeps a repository chosen before that the listing no longer returns", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		const archived = {
			...WEB_APP,
			slug: "archived-app",
			name: "Archived App",
			fullName: "example-ws/archived-app",
			url: "https://bitbucket.org/example-ws/archived-app",
		};

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				initialRepos={[{ ...archived, roleTag: "Legacy" }]}
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");
		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.click(screen.getByRole("button", { name: /Add 2 Repos/i }));

		expect(onConfirm).toHaveBeenCalledWith([
			{ ...WEB_APP, roleTag: undefined, repoDescription: undefined },
			{ ...archived, roleTag: "Legacy", repoDescription: undefined },
		]);
	});

	it("with a project, shows the repositories chosen before as connected, their tag read-only", async () => {
		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				projectId="proj-1"
				initialRepos={[{ ...WEB_APP, roleTag: "Frontend" }]}
				onConfirm={vi.fn()}
			/>,
		);

		await screen.findByText("Web App");
		expect(
			screen.getByLabelText("Role tag for example-ws/web-app"),
		).toHaveAttribute("readonly");
	});

	it("with a project, hands back only the repositories that were connected", async () => {
		const user = userEvent.setup();
		const onConfirm = vi.fn();
		connectMock
			.mockResolvedValueOnce({
				integration: { id: "int-1" },
				success: true,
			})
			.mockRejectedValueOnce(new Error("Bitbucket token invalid"));

		render(
			<BitbucketRepoPicker
				open={true}
				onOpenChange={vi.fn()}
				organizationId="org-1"
				projectId="proj-1"
				onConfirm={onConfirm}
			/>,
		);

		await screen.findByText("Web App");
		await user.click(
			screen.getByRole("checkbox", { name: "Select example-ws/web-app" }),
		);
		await user.click(
			screen.getByRole("checkbox", {
				name: "Select example-ws/api-service",
			}),
		);
		await user.click(screen.getByRole("button", { name: /Add 2 Repos/i }));

		await waitFor(() => {
			expect(onConfirm).toHaveBeenCalledTimes(1);
		});
		expect(
			onConfirm.mock.calls[0]?.[0].map(
				(repo: { fullName: string }) => repo.fullName,
			),
		).toEqual(["example-ws/web-app"]);
	});
});
