import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	list: vi.fn(),
	check: vi.fn(),
	setPmCredential: vi.fn(),
	setRepoCredential: vi.fn(),
	flag: { on: true },
}));

vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => m.flag.on,
}));
// A plain select stands in for the credential picker: its value and choices.
vi.mock("@saas/credential-manager/components/CredentialPicker", () => ({
	CredentialPicker: ({
		value,
		onChange,
		provider,
	}: {
		value: string | null;
		onChange: (id: string | null) => void;
		provider: string;
	}) => (
		<select
			aria-label={`${provider} credential`}
			value={value ?? ""}
			onChange={(e) => onChange(e.target.value || null)}
		>
			<option value="">connection</option>
			<option value="c1">c1</option>
			<option value="c2">c2</option>
		</select>
	),
}));

vi.mock("next/navigation", () => ({
	useParams: () => ({ organizationSlug: "example-org" }),
}));
vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			connections: { check: m.check, setPmCredential: m.setPmCredential },
			repositoryIntegrations: { setCredential: m.setRepoCredential },
		},
	},
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			connections: {
				list: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["connections", input],
						queryFn: () => m.list(input),
					}),
				},
			},
		},
	},
}));

import { ProjectConnectionsSettings } from "../ProjectConnectionsSettings";

const rows = [
	{
		id: "pm",
		kind: "pm",
		pmServerKey: "github-remote",
		pmContainerId: "PVT_board",
		title: "github-projects: example-org / Roadmap (#3)",
		detail: "PM tool sync",
		settingsTab: "project-management",
		credential: {
			id: "c1",
			label: "Board token",
			provider: "GITHUB",
			kind: "PAT",
			status: "NEEDS_REAUTH",
			externalAccountLogin: "example-dev",
			lastCheckedAt: null,
			lastError: "GitHub rejected the stored secret (401).",
		},
		person: null,
		usesViewerConnection: false,
		state: "attention",
		stateText: "GitHub rejected the stored secret (401).",
		lastActivityAt: null,
	},
	{
		id: "repository:r1",
		kind: "repository",
		repositoryIntegrationId: "r1",
		repositoryProvider: "GITHUB",
		title: "example-org/app",
		detail: "GITHUB repository",
		settingsTab: "development",
		credential: null,
		person: { id: "u1", name: "Dev Example", email: "dev@example.com" },
		usesViewerConnection: false,
		state: "ok",
		stateText: null,
		lastActivityAt: null,
	},
];

function renderPage(canEdit = true) {
	const onOpenTab = vi.fn();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<ProjectConnectionsSettings
				project={{ id: "p1", organizationId: "o1" }}
				canEdit={canEdit}
				onOpenTab={onOpenTab}
			/>
		</QueryClientProvider>,
	);
	return { onOpenTab, user: userEvent.setup() };
}

beforeEach(() => {
	m.list
		.mockReset()
		.mockResolvedValue({ connections: rows, needsAttention: 1 });
	m.flag.on = true;
	m.setPmCredential.mockReset().mockResolvedValue({});
	m.setRepoCredential.mockReset().mockResolvedValue({});
	m.check.mockReset().mockResolvedValue({ checked: [], rows: [] });
});

describe("ProjectConnectionsSettings", () => {
	it("shows what each row uses and which need attention", async () => {
		renderPage();
		expect(
			await screen.findByText(
				"github-projects: example-org / Roadmap (#3)",
			),
		).toBeInTheDocument();
		// Acts-as column: the credential's account, and the person for a repository.
		expect(
			screen.getByRole("cell", { name: "example-dev" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("cell", { name: "Dev Example" }),
		).toBeInTheDocument();
		expect(screen.getByText("1 of 2 need attention")).toBeInTheDocument();
		expect(
			screen.getAllByText("GitHub rejected the stored secret (401).")
				.length,
		).toBeGreaterThan(0);
		expect(
			screen.getByRole("link", { name: "Manage credentials" }),
		).toHaveAttribute(
			"href",
			"/app/example-org/connections?tab=credentials",
		);
	});

	it("opens the settings tab a row is changed in", async () => {
		const { onOpenTab, user } = renderPage();
		await user.click(
			await screen.findByRole("button", { name: "Repository settings" }),
		);
		expect(onOpenTab).toHaveBeenCalledWith("development");
	});

	it("checks the credentials for an editor only", async () => {
		const { user } = renderPage();
		await user.click(
			await screen.findByRole("button", { name: "Check credentials" }),
		);
		expect(m.check).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "o1",
		});
	});

	it("hides the check from a viewer", async () => {
		renderPage(false);
		await screen.findByText("example-org/app");
		expect(
			screen.queryByRole("button", { name: "Check credentials" }),
		).toBeNull();
	});

	it("switches the PM tool's credential in place", async () => {
		const { user } = renderPage();
		const [pmPicker] = await screen.findAllByLabelText("GITHUB credential");
		await user.selectOptions(pmPicker as HTMLElement, "c2");
		expect(m.setPmCredential).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "o1",
			credentialId: "c2",
		});
	});

	it("switches a repository's credential in place", async () => {
		const { user } = renderPage();
		const pickers = await screen.findAllByLabelText("GITHUB credential");
		await user.selectOptions(pickers[1] as HTMLElement, "c1");
		expect(m.setRepoCredential).toHaveBeenCalledWith({
			projectId: "p1",
			integrationId: "r1",
			credentialId: "c1",
		});
	});

	it("offers no picker while the credential manager is off", async () => {
		m.flag.on = false;
		renderPage();
		await screen.findByText("example-org/app");
		expect(screen.queryByLabelText("GITHUB credential")).toBeNull();
	});
});
