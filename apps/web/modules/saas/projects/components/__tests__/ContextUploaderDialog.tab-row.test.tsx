/**
 * @vitest-environment jsdom
 */

/**
 * The Add Context dialog's source tabs (Fizzy #3670).
 *
 * The row used to scroll sideways behind a hidden scrollbar, with labels free
 * to break: "Google Docs" took two lines, its icon was squeezed, and the tab
 * sat past the dialog's edge. jsdom has no layout, so the classes that decide
 * it are pinned here.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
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
	if (!HTMLElement.prototype.hasPointerCapture) {
		HTMLElement.prototype.hasPointerCapture = (() => false) as never;
	}
	if (!HTMLElement.prototype.scrollIntoView) {
		HTMLElement.prototype.scrollIntoView = (() => undefined) as never;
	}
});

const mocks = vi.hoisted(() => ({
	flags: new Set<string>(),
}));

vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: (key: string) => mocks.flags.has(key),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			contexts: {
				list: vi.fn().mockResolvedValue({ contexts: [] }),
				createUploadUrl: vi.fn(),
				processFile: vi.fn(),
				processLink: vi.fn(),
			},
		},
		searchProviders: {
			getUserProviders: vi.fn().mockResolvedValue([]),
			getOrganizationProviders: vi.fn().mockResolvedValue([]),
		},
		mcp: { configs: { list: vi.fn().mockResolvedValue([]) } },
		dataConnections: {
			list: vi.fn().mockResolvedValue({ connections: [] }),
		},
		workflows: {
			integrations: {
				listStatus: vi.fn().mockResolvedValue({ integrations: [] }),
			},
		},
	},
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org-1",
		organizationSlug: "example-org",
		basePath: "/app/example-org",
	}),
	useContextPath: (p: string) => `/app/example-org/${p}`,
}));

vi.mock("@saas/settings/hooks/use-settings-return-url", () => ({
	useSettingsReturnUrl: () => (path: string) => path,
}));

vi.mock("@analytics", () => ({
	useAnalytics: () => ({ trackEvent: vi.fn() }),
}));

vi.mock("../TeamsChatSelectorDialog", () => ({
	TeamsChatSelectorDialog: () => null,
}));
vi.mock("../SlackChannelSelectorDialog", () => ({
	SlackChannelSelectorDialog: () => null,
}));
vi.mock("../GoogleDocsSelectorDialog", () => ({
	GoogleDocsSelectorDialog: () => null,
}));
vi.mock("../ConfluenceResourceBrowser", () => ({
	ConfluenceResourceBrowser: () => null,
}));
vi.mock("../NotionResourceBrowser", () => ({
	NotionResourceBrowser: () => null,
}));
vi.mock("../IntegrationPageBrowser", () => ({
	IntegrationPageBrowser: () => null,
}));

vi.mock("../document-folders/ConnectDocumentFolderDialog", () => ({
	ConnectDocumentFolderDialog: () => null,
}));

import { ContextUploaderDialog } from "../ContextUploaderDialog";

function renderDialog(
	meetingActions?: React.ReactNode,
	onConnectRepository?: () => void,
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={queryClient}>
			<ContextUploaderDialog
				meetingActions={meetingActions}
				onConnectRepository={onConnectRepository}
				open
				onOpenChange={vi.fn()}
				projectId="proj-1"
			/>
		</QueryClientProvider>,
	);
}

/** The source tabs, without the URL tab's own Single / Multiple pair. */
function sourceTabs() {
	return within(
		screen.getByRole("tablist", { name: "Context source" }),
	).getAllByRole("tab");
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.flags.clear();
});

describe("ContextUploaderDialog — source tabs", () => {
	it.each([
		["the standard sources", false],
		["the document-folder sources as well", true],
	])("keeps every label on one line, with %s", async (_, cloudDrive) => {
		if (cloudDrive) {
			mocks.flags.add("CLOUD_DRIVE_FOLDERS");
		}
		renderDialog();

		expect(sourceTabs().map((tab) => tab.textContent)).toEqual([
			"File",
			"Link",
			"notes",
			"connectors",
		]);
		expect(screen.queryByRole("tab", { name: "Google Docs" })).toBeNull();
		await userEvent.click(sourceTabs()[3]);
		const tabs = within(
			screen.getByRole("tablist", { name: "connectors" }),
		).getAllByRole("tab");
		expect(tabs.map((tab) => tab.textContent)).toContain("Google Docs");
		expect(tabs).toHaveLength(cloudDrive ? 8 : 5);
		for (const tab of tabs) {
			expect(tab).toHaveClass("whitespace-nowrap");
			expect(tab.querySelector("svg")).toHaveClass("shrink-0");
		}
	});

	it("gives every tab the same spacing", () => {
		renderDialog();
		const spacing = sourceTabs().map((tab) =>
			[...tab.classList]
				.filter((c) => /^(gap|p[xy]?)-/.test(c))
				.join(" "),
		);
		expect(new Set(spacing).size).toBe(1);
	});

	it("wraps the tabs onto another row instead of hiding them past the edge", () => {
		renderDialog();
		const row = sourceTabs()[0].parentElement;
		expect(row).toHaveClass("flex-wrap");
		expect(row).not.toHaveClass("overflow-x-auto");
		expect(row).not.toHaveClass("no-scrollbar");
	});

	it("navigates source types and enabled connectors by keyboard", async () => {
		const user = userEvent.setup();
		renderDialog();
		sourceTabs()[0].focus();
		await user.keyboard("{ArrowLeft}");
		expect(sourceTabs()[3]).toHaveFocus();
		expect(sourceTabs()[3]).toHaveAttribute("aria-selected", "true");
		await user.tab();
		expect(screen.getByRole("tab", { name: "Teams" })).toHaveFocus();
		await user.keyboard("{End}");
		const googleDocs = screen.getByRole("tab", { name: /Google Docs/ });
		expect(googleDocs).toHaveFocus();
		expect(googleDocs).toHaveAttribute("aria-selected", "true");
		expect(
			screen.getByRole("button", { name: /Pick Google Docs/ }),
		).toBeInTheDocument();
	});
});

it("keeps meeting import available and defers provider lookups until the provider is chosen", async () => {
	const { orpcClient } = await import("@shared/lib/orpc-client");
	const meeting = vi.fn();
	renderDialog(
		<button type="button" onClick={meeting}>
			Add meeting
		</button>,
	);
	expect(orpcClient.mcp.configs.list).not.toHaveBeenCalled();
	await userEvent.click(screen.getByRole("button", { name: "Add meeting" }));
	expect(meeting).toHaveBeenCalledOnce();
	await userEvent.click(screen.getByRole("tab", { name: "connectors" }));
	expect(orpcClient.mcp.configs.list).not.toHaveBeenCalled();
	await userEvent.click(screen.getByRole("tab", { name: "Notion" }));
	expect(orpcClient.mcp.configs.list).toHaveBeenCalled();
});

it("shares organization lookups between the two page connectors and never sends an unscoped request", async () => {
	const { orpcClient } = await import("@shared/lib/orpc-client");
	const user = userEvent.setup();
	renderDialog();
	await user.click(sourceTabs()[3]);
	await user.click(screen.getByRole("tab", { name: "Notion" }));
	await user.click(screen.getByRole("tab", { name: "Confluence" }));
	expect(orpcClient.mcp.configs.list).toHaveBeenCalledExactlyOnceWith({
		organizationId: "org-1",
	});
	expect(orpcClient.projects.contexts.list).toHaveBeenCalledExactlyOnceWith({
		organizationId: "org-1",
		projectId: "proj-1",
		type: "INTEGRATION",
	});
});
it("offers the repository picker only with an authorized callback", async () => {
	const connect = vi.fn();
	renderDialog(undefined, connect);
	await userEvent.click(screen.getByRole("button", { name: "repository" }));
	expect(connect).toHaveBeenCalledOnce();
});
