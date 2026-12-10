import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => {
	const replace = vi.fn();
	// A stable router, as next/navigation hands back.
	return { mocks: { search: "", replace, router: { replace } } };
});

vi.mock("next/navigation", () => ({
	useRouter: () => mocks.router,
	usePathname: () => "/app/example-org/projects/p-1",
	useSearchParams: () => new URLSearchParams(mocks.search),
}));

import { buildRoadmapAiSearchRoute } from "../../../lib/stories/routes";
import { useRoadmapAiSearchDeepLink } from "../use-roadmap-ai-search-deep-link";

beforeEach(() => {
	mocks.search = "";
	mocks.replace.mockReset();
});

describe("useRoadmapAiSearchDeepLink", () => {
	it("opens AI search on the query a Search Roadmap link carries, unchanged, and strips it", () => {
		const query = "Login fails & #42 ?";
		const link = buildRoadmapAiSearchRoute(
			"/app/example-org",
			"p-1",
			query,
		);
		mocks.search = link.split("?")[1] ?? "";
		const open = vi.fn();

		renderHook(() => useRoadmapAiSearchDeepLink(open));

		expect(open).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledWith(query);
		expect(mocks.replace).toHaveBeenCalledWith(
			"/app/example-org/projects/p-1?tab=stories",
			{ scroll: false },
		);
	});

	it("opens nothing without the param", () => {
		mocks.search = "tab=stories";
		const open = vi.fn();

		renderHook(() => useRoadmapAiSearchDeepLink(open));

		expect(open).not.toHaveBeenCalled();
	});
});
