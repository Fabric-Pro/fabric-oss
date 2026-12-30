import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ProjectSourceProgress } from "../ProjectSourceProgress";

const repo = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			contexts: {
				repositorySync: {
					get: {
						queryOptions: ({ input }: { input: unknown }) => ({
							queryKey: ["repository", input],
							queryFn: () => repo(input),
						}),
					},
				},
				manifest: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["manifest", input],
						queryFn: () => read(input),
					}),
				},
			},
		},
	},
}));
vi.mock("next-intl", async (loadActual) => {
	const { createTranslator } = await loadActual<typeof import("next-intl")>();
	const { default: messages } = await import(
		"@repo/i18n/translations/en.json"
	);
	return {
		useLocale: () => "en",
		useTranslations: (namespace: string) =>
			createTranslator({ locale: "en", messages, namespace }),
	};
});
let sourceNumber = 0;
const row = (readiness: string, age = 0, indexingExcluded = false) => ({
	sourceId: String(++sourceNumber),
	readiness,
	indexingExcluded,
	updatedAt: new Date(Date.now() - age).toISOString(),
	title: "Private title",
});
const mount = (
	sourceCount = 1,
	completeDocuments = 0,
	tickets = {},
	client = new QueryClient(),
) =>
	render(
		<QueryClientProvider client={client}>
			<ProjectSourceProgress
				basePath="/app/example-org"
				organizationId="org-1"
				projectId="project-1"
				sourceCount={sourceCount}
				completeDocuments={completeDocuments}
				tickets={tickets}
			/>
		</QueryClientProvider>,
	);
beforeEach(() => {
	read.mockReset();
	repo.mockReset().mockResolvedValue({ configured: null });
});
it("limits the overview to recent metadata and opens an editable cited brief without copying source data", async () => {
	read.mockResolvedValue({
		total: 55,
		sources: [
			row("ready"),
			row("pending"),
			row("inspection_required"),
			row("ready", 0, true),
		],
		pagination: { hasMore: true },
	});
	mount(55);
	const link = await screen.findByRole("link", {
		name: "Ask Stella for a brief",
	});
	expect(read).toHaveBeenCalledWith({
		organizationId: "org-1",
		projectId: "project-1",
		limit: 50,
		offset: 0,
		includeCodeContexts: false,
	});
	expect(screen.getByText(/Latest 4 of 55/)).toHaveTextContent(
		/1 readable source · 1 processing · 2 for separate review/,
	);
	expect(screen.getAllByText("Private title")).toHaveLength(3);
	const url = new URL((link as HTMLAnchorElement).href);
	expect(url.pathname).toBe("/app/example-org/agents/fabric-ai");
	expect(url.searchParams.get("projectId")).toBe("project-1");
	expect(url.searchParams.get("prompt")).toContain("Cite the source");
	expect(url.searchParams.toString()).not.toContain("Private");
});
it("does not suggest a brief for a failed, stalled, pending, unavailable or excluded source", async () => {
	read.mockResolvedValue({
		sources: [
			row("pending", 600000),
			row("failed"),
			row("unavailable"),
			row("pending"),
			row("ready", 0, true),
		],
		pagination: {},
	});
	mount(5);
	await screen.findByText(
		/1 processing · 3 to check · 1 for separate review/,
	);
	expect(screen.queryByRole("link")).toBeNull();
});
it("can retry without presenting errors as missing sources", async () => {
	read.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
		sources: [],
		pagination: {},
	});
	mount();
	fireEvent.click(await screen.findByText("Try again"));
	await screen.findByText("No files or notes to review yet.");
	expect(screen.queryByRole("link")).toBeNull();
});
it("keeps completed documents separate from ticket freshness and skips empty requests", () => {
	mount(0, 1, {
		projectManagementMcpServerId: "s1",
		projectManagementContainerId: "box",
		adoStatePollActive: true,
		lastAdoStatePollAt: new Date(0),
	});
	expect(
		screen.getByText(/1 completed document · Ticket sync overdue/),
	).toBeTruthy();
	expect(screen.getByRole("link")).toBeTruthy();
	expect(read).not.toHaveBeenCalled();
});

it("refreshes even a recently completed manifest when uploads remount the card", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: 60000 } },
	});
	read.mockResolvedValueOnce({
		sources: [row("ready")],
		pagination: {},
	}).mockResolvedValue({
		sources: [row("ready"), row("pending")],
		pagination: {},
	});
	const view = mount(1, 0, {}, client);
	await screen.findByText(/1 readable source/);
	view.unmount();
	mount(2, 0, {}, client);
	await screen.findByText(/1 processing/);
});

it("notices an in-place source edit after extraction was already idle", async () => {
	read.mockResolvedValueOnce({
		sources: [row("ready")],
		pagination: {},
	}).mockResolvedValue({ sources: [row("pending")], pagination: {} });
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	try {
		const view = mount();
		await screen.findByText(/1 readable source/);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(60_000);
		});
		await screen.findByText(/1 processing/);
		expect(screen.queryByRole("link")).toBeNull();
		view.unmount();
	} finally {
		vi.useRealTimers();
	}
});

it.each([
	[false, null, "Manual repository sync"],
	[true, null, "Automatic repository sync"],
	[true, "REF_MISSING", "Paused"],
] as const)(
	"shows actual repository state and its last applied time",
	async (automatic, automaticPausedReason, label) => {
		repo.mockResolvedValue({
			configured: {
				automatic,
				automaticPausedReason,
				integration: { status: "ACTIVE" },
			},
			lastAppliedRun: {
				status: "SUCCEEDED",
				finishedAt: "2026-01-03T01:02:00Z",
			},
			canConfigure: true,
		});
		mount(0, 1);
		expect(await screen.findByRole("status")).toHaveTextContent(label);
		expect(screen.getByRole("status")).toHaveTextContent("Last sync");
		expect(
			screen.getByRole("link", { name: "Manage sync" }),
		).toHaveAttribute(
			"href",
			"/app/example-org/projects/project-1?tab=context#repository-sync",
		);
	},
);
it("does not present an unsuccessful check as a successful sync", async () => {
	repo.mockResolvedValue({
		configured: { automatic: true, integration: { status: "ACTIVE" } },
		latestFinishedRun: {
			status: "FAILED",
			finishedAt: "2026-01-03T01:02:00Z",
		},
	});
	mount(0, 1);
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Check connection",
	);
	expect(screen.getByRole("status")).not.toHaveTextContent("Last sync");
	expect(screen.queryByText("Manage sync")).toBeNull();
});

it.each([
	["FAILED", "Check connection"],
	["PARTIAL", "Some files need review"],
	["INDEXING", "Indexing files"],
])("shows %s before any sources are counted", async (status, label) => {
	repo.mockResolvedValue({
		configured: { automatic: false, integration: { status: "ACTIVE" } },
		lastAppliedRun:
			status === "INDEXING"
				? null
				: { status, finishedAt: "2026-01-03T01:02:00Z" },
		awaitingIndexCount: status === "INDEXING" ? 1 : 0,
	});
	mount(0);
	const statusLine = await screen.findByRole("status");
	expect(statusLine).toHaveTextContent(label);
	if (status === "FAILED") {
		expect(statusLine).not.toHaveTextContent("Last sync");
	}
});
