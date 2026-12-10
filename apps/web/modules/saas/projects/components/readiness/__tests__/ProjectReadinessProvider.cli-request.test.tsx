/**
 * Global search's request for the Connect CLI window (Fizzy #3759).
 *
 * The provider lives in the project layout, so it holds the request across
 * the swap from the layout's readiness panel to the project page's own.
 */

import { requestReadinessAction } from "@saas/projects/lib/readiness-actions";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ProjectReadinessProvider,
	useProjectReadiness,
} from "../ProjectReadinessProvider";

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			readiness: {
				get: vi.fn().mockResolvedValue({
					enabled: false,
					level: "READY",
					items: [],
					attention: {
						levelDropped: false,
						changes: [],
						autoExpandedAt: null,
					},
				}),
				markSeen: vi.fn(),
			},
		},
	},
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org-1",
		isResolvingOrganization: false,
	}),
}));

vi.mock("next/navigation", () => ({
	useParams: () => ({ organizationSlug: "example-org", id: "project-1" }),
}));

function Request() {
	const readiness = useProjectReadiness();
	return (
		<button type="button" onClick={readiness?.clearConnectCliRequest}>
			{readiness?.connectCliRequested ? "requested" : "idle"}
		</button>
	);
}

function renderProvider() {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<ProjectReadinessProvider projectId="project-1">
				<Request />
			</ProjectReadinessProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	sessionStorage.clear();
});

describe("the Connect CLI request", () => {
	it("is held from a request made while the project is open until it is cleared", () => {
		renderProvider();
		expect(screen.getByRole("button")).toHaveTextContent("idle");

		act(() => requestReadinessAction("project-1", { kind: "connect-cli" }));
		expect(screen.getByRole("button")).toHaveTextContent("requested");

		act(() => screen.getByRole("button").click());
		expect(screen.getByRole("button")).toHaveTextContent("idle");
	});

	it("is held from a request made before the project opened", () => {
		requestReadinessAction("project-1", { kind: "connect-cli" });

		renderProvider();

		expect(screen.getByRole("button")).toHaveTextContent("requested");
	});

	it("ignores a request for another project", () => {
		renderProvider();

		act(() => requestReadinessAction("project-2", { kind: "connect-cli" }));

		expect(screen.getByRole("button")).toHaveTextContent("idle");
	});
});
