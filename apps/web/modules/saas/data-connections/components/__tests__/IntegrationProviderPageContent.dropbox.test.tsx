/**
 * The Dropbox provider page (Fizzy #2808). Dropbox has no runtime actions:
 * the page is the person's own Dropbox connection for project document
 * folders, offered only while document folders are on for the organization
 * and the instance has a Dropbox app. Connecting reuses the document folder
 * sign-in (`connectAccount`); disconnecting asks first.
 */

import type { FeatureFlagKey } from "@repo/utils/feature-flag-registry";
import { FeatureFlagProvider } from "@saas/shared/components/FeatureFlagProvider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	isConfigured,
	oauthStatus,
	oauthDisconnect,
	listIntegrations,
	connectAccount,
	orgContext,
	toastError,
	toastSuccess,
	toastInfo,
} = vi.hoisted(() => ({
	isConfigured: vi.fn(),
	oauthStatus: vi.fn(),
	oauthDisconnect: vi.fn(),
	listIntegrations: vi.fn(),
	connectAccount: vi.fn(),
	orgContext: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
	toastInfo: vi.fn(),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => orgContext(),
}));
vi.mock("@saas/shared/lib/use-monitoring-feature-flag", () => ({
	useMonitoringFeatureFlag: () => false,
}));
vi.mock("../../hooks/useProviderHealth", () => ({
	useProviderHealth: () => ({ byProviderKey: {} }),
}));
vi.mock("@saas/workflows/lib/plugins", () => ({
	getIntegration: () => null,
}));
vi.mock("@saas/workflows/components/integrations/IntegrationBrandIcon", () => ({
	IntegrationBrandIcon: () => null,
}));
vi.mock("../IntegrationIncidentDrawer", () => ({
	IntegrationIncidentDrawer: () => null,
}));
vi.mock("sonner", () => ({
	toast: { success: toastSuccess, error: toastError, info: toastInfo },
}));
// The real helpers (`messageOf`, `useReturnFocus`); only the popup sign-in
// is replaced.
vi.mock(
	"@saas/projects/components/document-folders/use-document-folders",
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import("@saas/projects/components/document-folders/use-document-folders")
		>()),
		connectAccount: (...args: unknown[]) => connectAccount(...args),
	}),
);
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		workflows: { integrations: { list: listIntegrations } },
		integrations: {
			oauth: {
				isConfigured,
				status: oauthStatus,
				disconnect: oauthDisconnect,
			},
		},
	},
}));

import { IntegrationProviderPageContent } from "../IntegrationProviderPageContent";

function renderDropboxPage({
	cloudDriveFolders = true,
	userRole = "admin",
}: {
	cloudDriveFolders?: boolean;
	userRole?: string;
} = {}) {
	orgContext.mockReturnValue({ organizationId: "org-example", userRole });
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={client}>
			<FeatureFlagProvider
				value={
					{
						CLOUD_DRIVE_FOLDERS: cloudDriveFolders,
					} as Record<FeatureFlagKey, boolean>
				}
			>
				<IntegrationProviderPageContent
					provider="DROPBOX"
					settingsBasePath="/app/example-org/settings/integrations"
				/>
			</FeatureFlagProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	listIntegrations.mockResolvedValue({ integrations: [] });
	isConfigured.mockResolvedValue({
		configured: true,
		providerName: "Dropbox",
	});
	oauthStatus.mockResolvedValue({
		connected: false,
		providerName: "Dropbox",
	});
	oauthDisconnect.mockResolvedValue({ success: true });
	connectAccount.mockResolvedValue(true);
});

describe("IntegrationProviderPageContent — Dropbox", () => {
	it("offers Connect when document folders are on and Dropbox is set up, with no actions placeholder", async () => {
		renderDropboxPage();

		expect(
			await screen.findByRole("button", { name: "Connect Dropbox" }),
		).toBeInTheDocument();
		expect(isConfigured).toHaveBeenCalledWith({
			provider: "DROPBOX",
			organizationId: "org-example",
		});
		expect(oauthStatus).toHaveBeenCalledWith({
			provider: "DROPBOX",
			organizationId: "org-example",
		});
		expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
		expect(
			screen.queryByText("Actions setup not yet available"),
		).not.toBeInTheDocument();
		expect(screen.queryByText("Capability status")).not.toBeInTheDocument();
		expect(screen.queryByText("Open setup docs")).not.toBeInTheDocument();
		// Dropbox is not synced and searchable.
		expect(screen.queryByText("Knowledge")).not.toBeInTheDocument();
	});

	it("explains how to use the connection and links the in-app guide", async () => {
		renderDropboxPage();

		await screen.findByRole("button", { name: "Connect Dropbox" });
		expect(
			screen.getByText("Click Add context and choose the Dropbox tab."),
		).toBeInTheDocument();
		expect(
			screen.getByText(/each teammate connects their own Dropbox/),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: /Dropbox guide/ }),
		).toHaveAttribute("href", "/docs/integrations/dropbox");
	});

	it("connects through the document folder sign-in, then reads the status again", async () => {
		const user = userEvent.setup();
		renderDropboxPage();

		const connect = await screen.findByRole("button", {
			name: "Connect Dropbox",
		});
		oauthStatus.mockResolvedValue({
			connected: true,
			providerName: "Dropbox",
			email: "dev@example.com",
		});
		await user.click(connect);

		expect(connectAccount).toHaveBeenCalledWith(
			"DROPBOX",
			"org-example",
			expect.any(AbortSignal),
		);
		expect(
			await screen.findByText("Signed in as dev@example.com"),
		).toBeInTheDocument();
		expect(toastInfo).not.toHaveBeenCalled();
	});

	it("says once that Dropbox was not connected when the window closes without connecting", async () => {
		const user = userEvent.setup();
		renderDropboxPage();

		await user.click(
			await screen.findByRole("button", { name: "Connect Dropbox" }),
		);

		await waitFor(() =>
			expect(toastInfo).toHaveBeenCalledWith(
				"Dropbox was not connected.",
			),
		);
		expect(oauthStatus).toHaveBeenCalledTimes(2);
		expect(toastInfo).toHaveBeenCalledTimes(1);
		expect(toastError).not.toHaveBeenCalled();
	});

	it("says once that Dropbox was not connected when the sign-in reports a failure", async () => {
		const user = userEvent.setup();
		connectAccount.mockResolvedValue(false);
		renderDropboxPage();

		await user.click(
			await screen.findByRole("button", { name: "Connect Dropbox" }),
		);

		await waitFor(() =>
			expect(toastInfo).toHaveBeenCalledWith(
				"Dropbox was not connected.",
			),
		);
		expect(toastInfo).toHaveBeenCalledTimes(1);
	});

	it("offers a viewer no Connect, whom the server would refuse", async () => {
		renderDropboxPage({ userRole: "viewer" });

		expect(
			await screen.findByText(
				"Your role in this organization cannot connect Dropbox.",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Connect Dropbox" }),
		).not.toBeInTheDocument();
	});

	it("shows the popup-blocked message when the sign-in window cannot open", async () => {
		const user = userEvent.setup();
		connectAccount.mockRejectedValue(
			new Error(
				"Popup blocked by your browser. Allow popups for this site and try again.",
			),
		);
		renderDropboxPage();

		await user.click(
			await screen.findByRole("button", { name: "Connect Dropbox" }),
		);

		await waitFor(() =>
			expect(toastError).toHaveBeenCalledWith(
				"Popup blocked by your browser. Allow popups for this site and try again.",
			),
		);
	});

	it("shows Connected and disconnects only after a confirmation that warns about document folders", async () => {
		const user = userEvent.setup();
		oauthStatus.mockResolvedValue({
			connected: true,
			providerName: "Dropbox",
			name: "Example Person",
		});
		renderDropboxPage();

		expect(
			await screen.findByText("Signed in as Example Person"),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Connect Dropbox" }),
		).not.toBeInTheDocument();

		const opener = screen.getByRole("button", { name: "Disconnect" });
		await user.click(opener);

		// Cancelling puts focus back on the button that opened the dialog.
		await user.click(
			within(await screen.findByRole("alertdialog")).getByRole("button", {
				name: "Cancel",
			}),
		);
		await waitFor(() =>
			expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
		);
		expect(opener).toHaveFocus();

		await user.click(opener);
		const dialog = await screen.findByRole("alertdialog");
		expect(
			within(dialog).getByText(
				/Project document folders read with this connection will ask to Reconnect/,
			),
		).toBeInTheDocument();
		expect(oauthDisconnect).not.toHaveBeenCalled();

		oauthStatus.mockResolvedValue({
			connected: false,
			providerName: "Dropbox",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Disconnect" }),
		);

		await waitFor(() =>
			expect(oauthDisconnect).toHaveBeenCalledWith({
				provider: "DROPBOX",
				organizationId: "org-example",
			}),
		);
		expect(
			await screen.findByRole("button", { name: "Connect Dropbox" }),
		).toBeInTheDocument();
		expect(toastSuccess).toHaveBeenCalledWith("Dropbox disconnected");
	});

	it("lets a connected person sign in again, for a grant Dropbox revoked or expired", async () => {
		const user = userEvent.setup();
		oauthStatus.mockResolvedValue({
			connected: true,
			providerName: "Dropbox",
		});
		renderDropboxPage({ userRole: "member" });

		await user.click(
			await screen.findByRole("button", { name: "Reconnect" }),
		);

		expect(connectAccount).toHaveBeenCalledWith(
			"DROPBOX",
			"org-example",
			expect.any(AbortSignal),
		);
	});

	it("does not offer Disconnect to a member, whom the server would refuse", async () => {
		oauthStatus.mockResolvedValue({
			connected: true,
			providerName: "Dropbox",
		});
		renderDropboxPage({ userRole: "member" });

		expect(
			await screen.findByText(
				/Only organization admins can disconnect Dropbox here/,
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Disconnect" }),
		).not.toBeInTheDocument();
	});

	it("offers no Connect while document folders are off", async () => {
		renderDropboxPage({ cloudDriveFolders: false });

		expect(
			await screen.findByText(
				/Dropbox is not available in this organization yet/,
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Connect Dropbox" }),
		).not.toBeInTheDocument();
		expect(screen.queryByText("How to use it")).not.toBeInTheDocument();
		expect(isConfigured).not.toHaveBeenCalled();
		expect(oauthStatus).not.toHaveBeenCalled();
	});

	it("offers no Connect when the instance has no Dropbox app", async () => {
		isConfigured.mockResolvedValue({
			configured: false,
			providerName: "Dropbox",
		});
		renderDropboxPage();

		expect(
			await screen.findByText(
				/Dropbox is not available in this organization yet/,
			),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Connect Dropbox" }),
		).not.toBeInTheDocument();
		expect(screen.queryByText("How to use it")).not.toBeInTheDocument();
		expect(oauthStatus).not.toHaveBeenCalled();
	});
});
