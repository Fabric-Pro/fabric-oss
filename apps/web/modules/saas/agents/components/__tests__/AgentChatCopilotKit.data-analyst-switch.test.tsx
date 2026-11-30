import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentChatCopilotKit } from "../AgentChatCopilotKit";

const m = vi.hoisted(() => ({
	enabled: false,
	agentId: "data_analyst",
	scope: "SYSTEM",
	metadata: vi.fn<() => object | null>(),
	configured: true,
	apiLoad: vi.fn(),
	documentLoad: vi.fn(),
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useEffectiveOrganizationId: (id?: string | null) =>
		id === undefined ? "org-example-1" : id,
	useOrganizationContext: () => ({
		organizationId: "org-example-1",
		basePath: "/app/example-org",
		organizationName: "Example",
		isOrgContext: true,
	}),
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => m.enabled,
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { agents: { registry: { get: vi.fn() } } },
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: ({ queryKey }: { queryKey: string[] }) =>
		queryKey[0] === "aiConfigStatus"
			? { data: { isConfigured: m.configured }, isLoading: false }
			: {
					data: {
						agentId: m.agentId,
						displayName: "Example agent",
						scope: m.scope,
						metadata: m.metadata(),
					},
					isLoading: false,
				},
}));
vi.mock("../AgentChatAPI", () => {
	m.apiLoad();
	return { AgentChatAPI: () => <div>API chat</div> };
});
vi.mock("../AgentChatCode", () => ({
	AgentChatCode: () => <div>Code chat</div>,
}));
vi.mock("../AgentChatDocument", () => {
	m.documentLoad();
	return { AgentChatDocument: () => <div>Document chat</div> };
});
vi.mock("../AgentChatGeneral", () => ({
	AgentChatGeneral: ({ runtimeUrl }: { runtimeUrl: string }) => (
		<div data-testid="legacy">{runtimeUrl}</div>
	),
}));
vi.mock("../data-analyst/DataAnalystChat", () => ({
	DataAnalystChat: ({ organizationId }: { organizationId: string }) => (
		<div data-testid="runtime">{organizationId}</div>
	),
}));
beforeEach(() => {
	m.enabled = false;
	m.agentId = "data_analyst";
	m.scope = "SYSTEM";
	m.metadata.mockReturnValue(null);
	m.configured = true;
});

describe("Data Analyst chat rollout", () => {
	it.each([false, true])(
		"uses the authorized route identity with rollout %s",
		async (enabled) => {
			m.enabled = enabled;
			render(
				<AgentChatCopilotKit
					agentId="registered-example"
					organization={{
						id: "org-route",
						slug: "route-org",
						name: "Route organization",
					}}
				/>,
			);
			if (enabled) {
				expect(screen.getByTestId("runtime")).toHaveTextContent(
					"org-route",
				);
			} else {
				expect(await screen.findByTestId("legacy")).toHaveTextContent(
					"/api/copilotkit?organizationId=org-route",
				);
			}
		},
	);
	it("uses authorized organization branding and settings when configuration is missing", () => {
		m.configured = false;
		render(
			<AgentChatCopilotKit
				agentId="registered-example"
				organization={{
					id: "org-route",
					slug: "route-org",
					name: "Route organization",
				}}
			/>,
		);
		expect(
			screen.getByText(/The organization "Route organization"/),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Configure AI Provider" }),
		).toHaveAttribute("href", "/app/route-org/settings/ai-providers");
	});
	it("keeps the existing CopilotKit mount when off", async () => {
		render(<AgentChatCopilotKit agentId="registered-example" />);
		expect(await screen.findByTestId("legacy")).toHaveTextContent(
			"/api/copilotkit?organizationId=org-example-1",
		);
		expect(screen.queryByTestId("runtime")).toBeNull();
	});
	it("uses the runtime for Data Analyst only, with the organization on screen", async () => {
		m.enabled = true;
		const { rerender } = render(
			<AgentChatCopilotKit agentId="registered-example" />,
		);
		expect(screen.getByTestId("runtime")).toHaveTextContent(
			"org-example-1",
		);
		expect(m.apiLoad).not.toHaveBeenCalled();
		expect(m.documentLoad).not.toHaveBeenCalled();
		m.agentId = "another_agent";
		rerender(<AgentChatCopilotKit agentId="registered-other" />);
		expect(await screen.findByTestId("legacy")).toBeInTheDocument();
	});
	it("freezes the switch at mount", async () => {
		const { rerender } = render(
			<AgentChatCopilotKit agentId="registered-example" />,
		);
		m.enabled = true;
		rerender(<AgentChatCopilotKit agentId="registered-example" />);
		expect(await screen.findByTestId("legacy")).toBeInTheDocument();
	});
	it("retains the provider-not-configured state", () => {
		m.enabled = true;
		m.configured = false;
		render(<AgentChatCopilotKit agentId="registered-example" />);
		expect(
			screen.getByText("AI Provider Not Configured"),
		).toBeInTheDocument();
		expect(screen.queryByTestId("runtime")).toBeNull();
	});
});

describe("Document Generator routing", () => {
	it.each([
		["document-generator", "document_generator"],
		["project-document-generator", "project_document_generator"],
	])(
		"opens the editor for the legacy system record at %s",
		async (slug, id) => {
			m.agentId = id;
			m.metadata.mockReturnValue({ category: "Document Generation" });

			render(<AgentChatCopilotKit agentId={slug} />);

			expect(
				await screen.findByText("Document chat"),
			).toBeInTheDocument();
		},
	);

	it("keeps metadata-based routing for custom document editors", async () => {
		m.agentId = "custom_document_agent";
		m.scope = "ORGANIZATION";
		m.metadata.mockReturnValue({
			capabilities: { requiresEditor: true, editorType: "document" },
		});

		render(<AgentChatCopilotKit agentId="custom-document-agent" />);

		expect(await screen.findByText("Document chat")).toBeInTheDocument();
	});

	it.each([
		["another_agent", "SYSTEM"],
		["document_generator", "ORGANIZATION"],
	])("keeps generic chat for %s with %s scope", async (id, scope) => {
		m.agentId = id;
		m.scope = scope;

		render(<AgentChatCopilotKit agentId="document-generator" />);

		expect(await screen.findByTestId("legacy")).toBeInTheDocument();
	});

	it("keeps an explicit editor opt-out on a system record", async () => {
		m.agentId = "document_generator";
		m.metadata.mockReturnValue({
			capabilities: { requiresEditor: false },
		});

		render(<AgentChatCopilotKit agentId="document-generator" />);

		expect(await screen.findByTestId("legacy")).toBeInTheDocument();
	});
});
