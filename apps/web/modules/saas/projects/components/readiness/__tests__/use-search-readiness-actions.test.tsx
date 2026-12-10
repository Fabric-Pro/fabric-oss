/**
 * The project readiness actions global search offers (Fizzy #3759).
 *
 * Search offers exactly what the checklist row offers this viewer, and a
 * result does what the row's button does: it opens the same page, editor or
 * window, and completes nothing itself.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	PROJECT_READINESS_ACTION_EVENT,
	readinessMessageKey,
} from "../../../lib/readiness-actions";
import type { ReadinessItem } from "../ProjectReadinessProvider";
import {
	offeredReadinessItems,
	useSearchReadinessActions,
} from "../use-search-readiness-actions";

const mocks = vi.hoisted(() => ({
	push: vi.fn(),
	readinessGet: vi.fn(),
	organizationId: "org-1" as string | null,
	pathname: "/app/example-org",
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: mocks.push }),
	usePathname: () => mocks.pathname,
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({ organizationId: mocks.organizationId }),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: { readiness: { get: mocks.readinessGet } },
	},
}));

// Resolve against the shipped catalogue, so a key with no copy fails here.
vi.mock("next-intl", async () => {
	const { readFileSync } = await import("node:fs");
	const messages = JSON.parse(
		readFileSync("../../packages/i18n/translations/en.json", "utf8"),
	) as Record<string, unknown>;
	const lookup = (path: string) =>
		path
			.split(".")
			.reduce<unknown>(
				(node, part) => (node as Record<string, unknown>)?.[part],
				messages,
			);
	return {
		useTranslations: (namespace: string) => (key: string) => {
			const message = lookup(`${namespace}.${key}`);
			if (typeof message !== "string") {
				throw new Error(`missing message: ${namespace}.${key}`);
			}
			return message;
		},
	};
});

/** The fields search reads; the rest of a payload item does not matter here. */
function item(
	key: string,
	overrides: Partial<ReadinessItem> = {},
): ReadinessItem {
	return {
		key,
		ctaLabelKey: `readiness.cta.${readinessMessageKey(key)}`,
		needLevel: "MUST",
		isComplete: false,
		manualState: null,
		isVisible: true,
		target: { kind: "tab", tab: "documents" },
		...overrides,
	} as ReadinessItem;
}

const ALL_TABS = new Set(["overview", "context", "documents", "stories"]);

function readiness(items: Item[], overrides = {}) {
	return {
		enabled: true,
		canAct: true,
		items,
		cliConnection: { viewerCanCreateKey: true },
		...overrides,
	};
}

describe("offeredReadinessItems", () => {
	const viewer = { organizationId: "org-1", reachableTabIds: ALL_TABS };

	it("offers an open item and a snoozed one, as the checklist row does", () => {
		const offered = offeredReadinessItems(
			readiness([
				item("prd"),
				item("architecture", {
					manualState: "SNOOZED",
					isComplete: false,
				}),
			]),
			viewer,
		);

		expect(offered.map(({ key }) => key)).toEqual(["prd", "architecture"]);
	});

	it("offers nothing for a completed, not-applicable or locked item", () => {
		const offered = offeredReadinessItems(
			readiness([
				item("prd", { isComplete: true }),
				item("architecture", { manualState: "NOT_APPLICABLE" }),
				item("qa-strategy", { isVisible: false }),
			]),
			viewer,
		);

		expect(offered).toEqual([]);
	});

	it("offers nothing to a viewer who may not act on the project", () => {
		expect(
			offeredReadinessItems(
				readiness([item("prd")], { canAct: false }),
				viewer,
			),
		).toEqual([]);
	});

	it("offers nothing while readiness is off for the project", () => {
		expect(
			offeredReadinessItems(
				readiness([item("prd")], { enabled: false }),
				viewer,
			),
		).toEqual([]);
	});

	it("leaves out an action whose tab this viewer cannot reach, but not a settings one", () => {
		const offered = offeredReadinessItems(
			readiness([
				item("security-scan", {
					target: { kind: "tab", tab: "security" },
				}),
				item("codebase-connected", {
					target: { kind: "settings", subTab: "development" },
				}),
			]),
			viewer,
		);

		expect(offered.map(({ key }) => key)).toEqual(["codebase-connected"]);
	});

	it("offers Connect CLI on the organization answer, not the project one", () => {
		const cli = item("api-key-for-cli", {
			target: { kind: "tab", tab: "overview" },
		});

		expect(
			offeredReadinessItems(readiness([cli], { canAct: false }), viewer),
		).toEqual([cli]);
		expect(
			offeredReadinessItems(
				readiness([cli], {
					cliConnection: { viewerCanCreateKey: false },
				}),
				viewer,
			),
		).toEqual([]);
		expect(
			offeredReadinessItems(readiness([cli]), {
				...viewer,
				organizationId: null,
			}),
		).toEqual([]);
	});
});

function wrapper({ children }: { children: ReactNode }) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
}

function renderActions({ projectId }: { projectId?: string }) {
	return renderHook(
		() =>
			useSearchReadinessActions({
				projectId,
				projectBasePath: "/app/example-org/projects/p1",
				projectName: "Example project",
				reachableTabIds: ALL_TABS,
				enabled: true,
			}),
		{ wrapper },
	);
}

describe("useSearchReadinessActions", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		sessionStorage.clear();
		mocks.organizationId = "org-1";
		mocks.pathname = "/app/example-org";
	});

	/** The actions once readiness has loaded, and what each request asked. */
	async function loadedActions(items: ReadinessItem[]) {
		mocks.readinessGet.mockResolvedValue(readiness(items));
		const { result } = renderActions({ projectId: "p1" });
		await waitFor(() => expect(result.current.isLoading).toBe(false));
		return result.current.actions;
	}

	function recordRequests() {
		const requests: unknown[] = [];
		const listen = (event: Event) =>
			requests.push((event as CustomEvent).detail);
		window.addEventListener(PROJECT_READINESS_ACTION_EVENT, listen);
		return {
			requests,
			stop: () =>
				window.removeEventListener(
					PROJECT_READINESS_ACTION_EVENT,
					listen,
				),
		};
	}

	it("names each action by its button and lists a shared button once, found by every item's name", async () => {
		const actions = await loadedActions([
			item("context-source", { target: { kind: "tab", tab: "context" } }),
			item("additional-context-sources", {
				target: { kind: "tab", tab: "context" },
			}),
			item("prd"),
			item("codebase-connected", {
				target: { kind: "settings", subTab: "development" },
			}),
		]);

		expect(actions.map(({ title }) => title)).toEqual([
			"Add context",
			"Create PRD",
			"Connect codebase",
		]);
		expect(actions[0]?.keywords).toMatch(/Additional context.*Context/is);
		expect(actions[2]?.subtitle).toBe(
			"Codebase connected · Example project",
		);
		expect(mocks.readinessGet).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "org-1",
		});
	});

	it("opens the checklist's own destination and asks it to open the editor", async () => {
		const [createPrd] = await loadedActions([item("prd")]);
		const { requests, stop } = recordRequests();

		createPrd?.run();

		stop();
		expect(createPrd?.opensWindow).toBe(true);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example-org/projects/p1?tab=documents&createDoc=PRD",
		);
		expect(requests).toEqual([
			{
				projectId: "p1",
				action: { kind: "create-document", documentType: "PRD" },
			},
		]);
	});

	it("opens a settings section without claiming focus for a window", async () => {
		const [connectCodebase] = await loadedActions([
			item("codebase-connected", {
				target: { kind: "settings", subTab: "development" },
			}),
		]);

		connectCodebase?.run();

		expect(connectCodebase?.opensWindow).toBe(false);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example-org/projects/p1?tab=settings&settingsTab=development&settingsAnchor=project-repository-settings",
		);
	});

	it("asks for the Connect CLI window over the page already open in the project", async () => {
		mocks.pathname = "/app/example-org/projects/p1/stories/s1";
		const [connectCli] = await loadedActions([
			item("api-key-for-cli", {
				target: { kind: "tab", tab: "overview" },
			}),
		]);
		const { requests, stop } = recordRequests();

		connectCli?.run();

		stop();
		expect(connectCli?.title).toBe("Connect CLI");
		expect(mocks.push).not.toHaveBeenCalled();
		expect(requests).toEqual([
			{ projectId: "p1", action: { kind: "connect-cli" } },
		]);
	});

	it("opens the project for the Connect CLI window from outside it", async () => {
		mocks.pathname = "/app/example-org/projects/p10";
		const [connectCli] = await loadedActions([
			item("api-key-for-cli", {
				target: { kind: "tab", tab: "overview" },
			}),
		]);

		connectCli?.run();

		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example-org/projects/p1?tab=overview",
		);
	});

	it("reads nothing and offers nothing without a project", () => {
		const { result } = renderActions({});

		expect(result.current).toEqual({ actions: [], isLoading: false });
		expect(mocks.readinessGet).not.toHaveBeenCalled();
	});
});
