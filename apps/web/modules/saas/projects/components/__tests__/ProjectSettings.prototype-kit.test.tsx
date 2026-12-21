/**
 * Settings ▸ Development shows the "Use Fabric UI kit for prototypes" toggle
 * (Fizzy #2611) only to project admins and owners while PROTOTYPE_SANDBOX is on.
 */

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
	useTranslations: (namespace?: string) => {
		const t = (key: string) => (namespace ? `${namespace}.${key}` : key);
		t.raw = () => ({});
		return t;
	},
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
	useSearchParams: () => new URLSearchParams(),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@tanstack/react-query", () => ({
	useMutation: () => ({ mutate: vi.fn(), isPending: false }),
	// The settings search box: its list is not loaded until the box is used.
	useQuery: () => ({ data: undefined, isSuccess: false, isError: false }),
	useQueryClient: () => ({
		invalidateQueries: vi.fn(),
		fetchQuery: vi.fn(),
	}),
}));

vi.mock("@shared/lib/orpc-client", () => ({ orpcClient: {} }));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			get: {
				queryKey: () => ["projects", "get"],
				queryOptions: () => ({ queryKey: ["projects", "get"] }),
			},
			// The settings search loads this list only once its box is used.
			listSearchableSettings: {
				queryOptions: () => ({
					queryKey: ["projects", "listSearchableSettings"],
					enabled: false,
				}),
			},
		},
	},
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({ basePath: "/app/example-org" }),
}));

vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: vi.fn() }),
}));

const flags = vi.hoisted(() => ({ PROTOTYPE_SANDBOX: true }));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: (flag: string) =>
		(flags as Record<string, boolean>)[flag] ?? false,
}));
vi.mock("@saas/prototypes/components/PrototypeKitSettings", () => ({
	PrototypeKitSettings: () => <div data-testid="prototype-kit-settings" />,
}));

vi.mock("@saas/shared/lib/feature-flags", () => ({
	isMonitoringFeatureEnabled: () => false,
}));

vi.mock("@saas/get-started/components/PageTourButton", () => ({
	PageTourButton: () => null,
}));

vi.mock("../../lib/project-tab-preferences", () => ({
	useProjectTabCustomization: () => ({
		config: null,
		saveConfig: { mutate: vi.fn(), isPending: false },
	}),
}));

vi.mock("@saas/time-tracking/components/ProjectTimeTrackingSettings", () => ({
	ProjectTimeTrackingSettings: () => null,
}));

vi.mock("../ProjectManagementSettings", () => ({
	ProjectManagementSettings: () => (
		<div data-testid="project-management-settings" />
	),
}));

vi.mock("../field-mapping/FieldMappingPanel", () => ({
	FieldMappingPanel: () => <div data-testid="field-mapping-panel" />,
}));

vi.mock("../ProjectTabVisibilitySettings", () => ({
	ProjectTabVisibilitySettings: () => (
		<div data-testid="project-tab-visibility-settings" />
	),
}));

vi.mock("../ActionItemRoutingSettings", () => ({
	ActionItemRoutingSettings: () => null,
}));
vi.mock("../GoogleDocsSelectorDialog", () => ({
	GoogleDocsSelectorDialog: () => null,
}));
vi.mock("../MeetingTranscriptSyncSettings", () => ({
	MeetingTranscriptSyncSettings: () => null,
}));
vi.mock("../PrdSourceSettings", () => ({ PrdSourceSettings: () => null }));
vi.mock("../ProjectAiAssistantTab", () => ({
	ProjectAiAssistantTab: () => null,
}));
vi.mock("../ProjectDatabricksKnowledgeSettings", () => ({
	ProjectDatabricksKnowledgeSettings: () => null,
}));
vi.mock("../ProjectEngagementSettings", () => ({
	ProjectEngagementSettings: () => null,
}));
vi.mock("../ProjectGeneralSettings", () => ({
	ProjectGeneralSettings: () => null,
}));
vi.mock("../ProjectImplementationDefaultsSettings", () => ({
	ProjectImplementationDefaultsSettings: () => null,
}));
vi.mock("../ProjectMembersSettings", () => ({
	ProjectMembersSettings: () => null,
}));
vi.mock("../ProjectNewsletterSettings", () => ({
	ProjectNewsletterSettings: () => null,
}));
vi.mock("../ProjectRepositoryIntegrationSettings", () => ({
	ProjectRepositoryIntegrationSettings: () => null,
}));
vi.mock("../PublishingSuiteSettings", () => ({
	PublishingSuiteSettings: () => null,
}));
vi.mock("../qa-settings/ProjectEnvironmentsSettings", () => ({
	ProjectEnvironmentsSettings: () => null,
}));
vi.mock("../qa-settings/TestingSettingsPanel", () => ({
	TestingSettingsPanel: () => null,
}));
vi.mock("../RagSettingsForm", () => ({ RagSettingsForm: () => null }));
vi.mock("../SlackChannelMonitorSettings", () => ({
	SlackChannelMonitorSettings: () => null,
}));
vi.mock("../TeamsChannelMonitorSettings", () => ({
	TeamsChannelMonitorSettings: () => null,
}));
vi.mock("../TeamsChatMonitorSettings", () => ({
	TeamsChatMonitorSettings: () => null,
}));
vi.mock("../coding-runs/LaunchFabricDesktopBar", () => ({
	LaunchFabricDesktopBar: () => null,
}));
vi.mock(
	"@saas/projects/components/capability-gates/CapabilityGateBanner",
	() => ({
		CapabilityGateBanner: () => null,
	}),
);

import { ProjectSettings } from "../ProjectSettings";

type ProjectProp = Parameters<typeof ProjectSettings>[0]["project"];

function makeProject(overrides: Partial<ProjectProp> = {}): ProjectProp {
	return {
		id: "project_example",
		name: "Example project",
		description: null,
		status: "ACTIVE",
		projectTypes: [],
		icon: null,
		color: null,
		tags: null,
		techStack: null,
		features: null,
		goals: null,
		createdAt: "2026-09-01T00:00:00.000Z",
		updatedAt: "2026-09-01T00:00:00.000Z",
		organizationId: "org_example",
		userId: "user_example",
		pmFieldMappingEnabled: false,
		canEditSettings: true,
		canUpdateProject: true,
		...overrides,
	};
}

function renderSettings(
	overrides: Partial<ProjectProp> = {},
	initialTab?: string,
) {
	if (initialTab) {
		sessionStorage.setItem(
			"fabric-project-settings-tab-project_example",
			initialTab,
		);
	}
	return render(
		<ProjectSettings
			project={makeProject(overrides)}
			currentUserId="user_example"
			tabMeta={[]}
		/>,
	);
}

beforeEach(() => {
	sessionStorage.clear();
	flags.PROTOTYPE_SANDBOX = true;
});

describe("ProjectSettings — prototype UI kit toggle", () => {
	it("shows the toggle to a project admin on the Development tab", () => {
		renderSettings({ canEditSettings: true }, "development");
		expect(
			screen.getByTestId("prototype-kit-settings"),
		).toBeInTheDocument();
	});

	it("hides it from members who cannot edit settings", () => {
		renderSettings({ canEditSettings: false }, "development");
		expect(
			screen.queryByTestId("prototype-kit-settings"),
		).not.toBeInTheDocument();
	});

	it("hides it while the prototype sandbox is off", () => {
		flags.PROTOTYPE_SANDBOX = false;
		renderSettings({ canEditSettings: true }, "development");
		expect(
			screen.queryByTestId("prototype-kit-settings"),
		).not.toBeInTheDocument();
	});
});
