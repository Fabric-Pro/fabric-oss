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
});
