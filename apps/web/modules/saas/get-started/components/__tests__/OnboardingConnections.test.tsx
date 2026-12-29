import {
	focusManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { OnboardingConnections } from "../OnboardingConnections";

const org = {
	organizationId: "example-id",
	basePath: "/app/example",
	isOrganizationAdmin: false,
	isGuest: false,
	userRole: "member" as string | null,
	isResolvingOrganization: false,
};
const status = vi.fn();
const sources = vi.fn();
const actions = vi.fn();
const tools = vi.fn();
vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { id: "member" } }),
}));
vi.mock("@saas/mcp/lib/fabric-tool-client", () => ({
	issueCommentConnections: (...args: unknown[]) => tools(...args),
}));
let linear = false;
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => org,
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => linear,
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		aiConfig: {
			resolution: { getStatus: (args: unknown) => status(args) },
		},
		dataConnections: { list: (args: unknown) => sources(args) },
		workflows: {
			integrations: { listStatus: (args: unknown) => actions(args) },
		},
	},
}));
function setup() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
	});
	return render(
		<QueryClientProvider client={client}>
			<OnboardingConnections />
		</QueryClientProvider>,
	);
}
beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(org, {
		isGuest: false,
		userRole: "member" as string | null,
		isOrganizationAdmin: false,
		isResolvingOrganization: false,
	});
	linear = false;
	tools.mockResolvedValue([]);
	status.mockResolvedValue({ canResolveProvider: true });
	sources.mockResolvedValue({
		connections: [
			{ provider: "NOTION", status: "ACTIVE" },
			{ provider: "SLACK", status: "EXPIRED" },
		],
	});
	actions.mockResolvedValue({
		integrations: [{ provider: "GITHUB", hasCredentials: true }],
	});
});
it("offers member AI setup and waits to fetch sources until a section is opened", async () => {
	setup();
	const ai = await screen.findByRole("link", { name: /ai.*available/i });
	expect(ai).toHaveAttribute(
		"href",
		"/app/example/settings/ai-providers?tab=personal",
	);
	expect(sources).not.toHaveBeenCalled();
	expect(actions).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: /sources/i }));
	expect(
		await screen.findByRole("link", { name: /Notion.*source/i }),
	).toHaveAttribute(
		"href",
		"/app/example/settings/integrations/providers/NOTION",
	);
	expect(
		screen.getByRole("link", { name: /Slack.*newTab/i }),
	).toHaveAttribute("target", "_blank");
	expect(sources).toHaveBeenCalledWith(
		expect.objectContaining({ organizationId: org.organizationId }),
	);
	expect(actions).toHaveBeenCalledWith({
		organizationId: org.organizationId,
	});
	fireEvent.click(screen.getByRole("button", { name: /work/i }));
	expect(screen.queryByText("Notion")).toBeNull();
	expect(
		screen.getByRole("link", { name: /github.*account/i }),
	).toHaveAttribute(
		"href",
		"/app/example/settings/integrations/actions/GITHUB",
	);
	expect(screen.getByRole("link", { name: /comments/i })).toHaveAttribute(
		"href",
		"/app/example/connections?tab=mcp&server=github-remote",
	);
	expect(screen.queryByText("Linear")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: /tools/i }));
	expect(screen.getByText("SuperPlane Cloud").closest("a")).toHaveAttribute(
		"href",
		"/app/example/connections?tab=mcp&setup=superplane-cloud",
	);
	expect(screen.getByText("HappyPath Factory").closest("a")).toHaveAttribute(
		"href",
		"/app/example/connections?tab=mcp&setup=happypath",
	);
});
it("uses admin AI settings and leaves provider links usable if the status lookup failed", async () => {
	org.isOrganizationAdmin = true;
	linear = true;
	status.mockRejectedValue(new Error("unavailable"));
	setup();
	await waitFor(() => expect(status).toHaveBeenCalledOnce());
	expect(screen.getByRole("link", { name: /ai/i })).toHaveAttribute(
		"href",
		"/app/example/settings/ai-providers",
	);
	expect(screen.queryByText(/available/i)).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: /work/i }));
	expect(screen.getByText("Linear")).toBeVisible();
});
it.each(["isGuest", "isResolvingOrganization"] as const)(
	"does not mount workspace actions or queries when %s",
	(flag) => {
		org[flag] = true;
		expect(setup().container).toBeEmptyDOMElement();
		expect(status).not.toHaveBeenCalled();
		expect(sources).not.toHaveBeenCalled();
	},
);
it("does not load setup for a guest without a seeded flag", () => {
	org.userRole = null;
	expect(setup().container).toBeEmptyDOMElement();
	expect(status).not.toHaveBeenCalled();
});

it("checks a newly linked account on return without fetching closed sections", async () => {
	actions.mockResolvedValueOnce({ integrations: [] });
	setup();
	fireEvent.click(screen.getByRole("button", { name: /work/i }));
	await waitFor(() => expect(actions).toHaveBeenCalledTimes(1));
	expect(screen.queryByRole("link", { name: /github.*account/i })).toBeNull();
	try {
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		expect(
			await screen.findByRole("link", { name: /github.*account/i }),
		).toBeVisible();
		expect(actions).toHaveBeenCalledTimes(2);
		expect(sources).toHaveBeenCalledTimes(2);
		fireEvent.click(screen.getByRole("button", { name: /work/i }));
		await waitFor(() => expect(screen.queryByText("GitLab")).toBeNull());
		const aiCalls = status.mock.calls.length;
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => expect(status).toHaveBeenCalledTimes(aiCalls + 1));
		expect(actions).toHaveBeenCalledTimes(2);
		expect(sources).toHaveBeenCalledTimes(2);
	} finally {
		focusManager.setFocused(undefined);
	}
});
it("retries only failed lookups and never labels an outage as connected", async () => {
	status.mockRejectedValueOnce(new Error("offline"));
	setup();
	fireEvent.click(await screen.findByRole("button", { name: "retryStatus" }));
	expect(
		await screen.findByRole("link", { name: /ai.*available/i }),
	).toBeVisible();
	expect(actions).not.toHaveBeenCalled();
	expect(sources).not.toHaveBeenCalled();
});

it("does not show a cached GitLab grant after a failed recheck and retries only the failed query", async () => {
	sources.mockResolvedValue({
		connections: [{ provider: "GITLAB", status: "ACTIVE" }],
	});
	actions
		.mockResolvedValueOnce({
			integrations: [
				{ provider: "GITLAB", connectionState: "connected" },
			],
		})
		.mockRejectedValueOnce(new Error("offline"));
	setup();
	fireEvent.click(screen.getByRole("button", { name: /work/i }));
	await screen.findByRole("link", { name: /gitlab.*account/i });
	try {
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		const retry = await screen.findByRole("button", {
			name: "retryStatus",
		});
		expect(
			screen.queryByRole("link", { name: /gitlab.*(account|source)/i }),
		).toBeNull();
		const healthy = [status.mock.calls.length, sources.mock.calls.length];
		fireEvent.click(retry);
		await screen.findByRole("link", { name: /github.*account/i });
		expect(actions).toHaveBeenCalledTimes(3);
		expect([status.mock.calls.length, sources.mock.calls.length]).toEqual(
			healthy,
		);
	} finally {
		focusManager.setFocused(undefined);
	}
});

it("checks GitHub tools separately and routes back to management when available", async () => {
	tools.mockResolvedValueOnce(["github"]);
	setup();
	expect(tools).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: /work/i }));
	expect(
		await screen.findByRole("link", { name: /comments.*available/i }),
	).toHaveAttribute("href", "/app/example/connections?tab=mcp");
	expect(tools).toHaveBeenCalledWith(
		org.organizationId,
		expect.any(AbortSignal),
	);
});
it.each([
	["EXPIRED", "reconnect"],
	["ERROR", "syncError"],
	["PENDING", "finish"],
	["PAUSED", "paused"],
	["SYNCING", "syncing"],
])(
	"shows source status %s even with a linked account",
	async (status, label) => {
		sources.mockResolvedValueOnce({
			connections: [{ provider: "SLACK", status }],
		});
		actions.mockResolvedValueOnce({
			integrations: [{ provider: "SLACK", hasCredentials: true }],
		});
		setup();
		fireEvent.click(screen.getByRole("button", { name: /sources/i }));
		const link = await screen.findByRole("link", {
			name: new RegExp(`Slack.*${label}`, "i"),
		});
		expect(link).toHaveAttribute(
			"href",
			"/app/example/settings/integrations/providers/SLACK",
		);
	},
);

it("prioritizes GitLab recovery over a connected sync row", async () => {
	sources.mockResolvedValueOnce({
		connections: [{ provider: "GITLAB", status: "CONNECTED" }],
	});
	actions.mockResolvedValueOnce({
		integrations: [
			{ provider: "GITLAB", connectionState: "needs-reconnect" },
		],
	});
	setup();
	fireEvent.click(screen.getByRole("button", { name: /work/i }));
	const link = await screen.findByRole("link", {
		name: /gitlab.*reconnect/i,
	});
	expect(link.querySelectorAll("svg")).toHaveLength(1);
});
it("keeps keyboard focus and retries only GitHub tools when reopening finds an outage", async () => {
	tools
		.mockResolvedValueOnce(["github"])
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce(["github"]);
	setup();
	const button = screen.getByRole("button", { name: /work/i });
	fireEvent.click(button);
	await screen.findByRole("link", { name: /comments.*available/i });
	fireEvent.click(button);
	fireEvent.click(button);
	const link = screen.getByRole("link", { name: /comments/i });
	link.focus();
	const retry = await screen.findByRole("button", { name: "retryStatus" });
	expect(link).toHaveFocus();
	expect(link).toHaveAttribute(
		"href",
		"/app/example/connections?tab=mcp&server=github-remote",
	);
	const count = actions.mock.calls.length;
	fireEvent.click(retry);
	expect(
		await screen.findByRole("link", { name: /comments.*available/i }),
	).toBe(link);
	expect(actions).toHaveBeenCalledTimes(count);
	expect(tools).toHaveBeenCalledTimes(3);
});
