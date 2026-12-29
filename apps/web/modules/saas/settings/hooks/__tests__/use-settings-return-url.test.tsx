import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSettingsReturnUrl } from "../use-settings-return-url";

const nav = vi.hoisted(() => ({ path: "", search: "" }));
vi.mock("next/navigation", () => ({
	usePathname: () => nav.path,
	useSearchParams: () => new URLSearchParams(nav.search),
}));

it.each([
	[
		"/app/example-org/projects/new",
		"",
		"draft_a",
		"/app/example-org/projects/new?projectId=draft_a",
	],
	[
		"/app/example-org/projects/new",
		"step=2&projectId=draft_b",
		"draft_b",
		"/app/example-org/projects/new?step=2&projectId=draft_b",
	],
	[
		"/app/example-org/projects/live",
		"tab=context",
		"live",
		"/app/example-org/projects/live?tab=context",
	],
	[
		"/app/example-org/projects/new",
		"",
		undefined,
		"/app/example-org/projects/new",
	],
])(
	"keeps the correct return destination for %s?%s",
	(path, search, projectId, expected) => {
		nav.path = path;
		nav.search = search;
		const { result } = renderHook(() => useSettingsReturnUrl(projectId));
		const link = new URL(
			result.current("/app/example-org/connections?tab=mcp"),
			"https://example.com",
		);
		expect(link.searchParams.get("returnTo")).toBe(expected);
		expect(link.searchParams.get("tab")).toBe("mcp");
	},
);
