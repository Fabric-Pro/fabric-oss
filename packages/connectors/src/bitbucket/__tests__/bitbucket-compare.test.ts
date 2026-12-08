import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compareRepositoryCommits } from "../../code-search";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const API = "https://api.bitbucket.org/2.0/repositories/example-ws/widgets";

const mockFetch = vi.fn();

beforeEach(() => {
	vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status });
}

function params(overrides: Record<string, unknown> = {}) {
	return {
		provider: "BITBUCKET" as const,
		token: "bb-token",
		email: "dev@example.com",
		owner: "example-ws",
		repo: "widgets",
		base: BASE,
		head: "main",
		...overrides,
	};
}

/** Answers by URL so the parallel requests can arrive in any order. */
function routeFetch(routes: {
	branch?: () => Response;
	ahead?: Array<() => Response>;
	behind?: Array<() => Response>;
	diffstat?: Array<() => Response>;
}) {
	const counters = { ahead: 0, behind: 0, diffstat: 0 };
	mockFetch.mockImplementation(async (href: string) => {
		const url = new URL(href);
		if (url.pathname.includes("/refs/branches/")) {
			return routes.branch?.() ?? json({}, 404);
		}
		if (url.pathname.endsWith("/commits")) {
			const key =
				url.searchParams.get("include") === HEAD ? "ahead" : "behind";
			const pages = routes[key] ?? [() => json({ values: [] })];
			return pages[counters[key]++]?.() ?? json({}, 500);
		}
		if (url.pathname.includes("/diffstat/")) {
			const pages = routes.diffstat ?? [() => json({ values: [] })];
			return pages[counters.diffstat++]?.() ?? json({}, 500);
		}
		return json({}, 404);
	});
}

describe("compareRepositoryCommits — Bitbucket", () => {
	it("resolves the branch, counts commits both ways and lists every changed path", async () => {
		routeFetch({
			branch: () => json({ target: { hash: HEAD } }),
			ahead: [() => json({ values: [{ hash: "1" }, { hash: "2" }] })],
			behind: [() => json({ values: [] })],
			diffstat: [
				() =>
					json({
						values: [
							{
								old: { path: "src/a.ts" },
								new: { path: "src/a.ts" },
							},
							{
								old: { path: "src/old.ts" },
								new: { path: "src/new.ts" },
							},
							{ old: { path: "src/gone.ts" }, new: null },
							{ old: null, new: { path: "src/added.ts" } },
						],
					}),
			],
		});

		const result = await compareRepositoryCommits(params());

		expect(result).toEqual({
			status: "ahead",
			aheadBy: 2,
			behindBy: 0,
			changedFiles: [
				"src/a.ts",
				"src/old.ts",
				"src/new.ts",
				"src/gone.ts",
				"src/added.ts",
			],
			headSha: HEAD,
			truncated: false,
		});
		const urls = mockFetch.mock.calls.map(([href]) => new URL(href));
		const diffstat = urls.find((u) => u.pathname.includes("/diffstat/"));
		expect(diffstat?.pathname).toBe(
			`/2.0/repositories/example-ws/widgets/diffstat/${HEAD}..${BASE}`,
		);
		expect(diffstat?.searchParams.get("topic")).toBe("false");
		const ahead = urls.find(
			(u) =>
				u.pathname.endsWith("/commits") &&
				u.searchParams.get("include") === HEAD,
		);
		expect(ahead?.searchParams.get("exclude")).toBe(BASE);
		for (const [, init] of mockFetch.mock.calls) {
			expect(init.headers.Authorization).toBe(
				`Basic ${Buffer.from("dev@example.com:bb-token").toString("base64")}`,
			);
			expect(init.redirect).toBe("manual");
		}
	});

	it("uses a commit head as is and reports diverged when both sides have commits", async () => {
		routeFetch({
			ahead: [() => json({ values: [{ hash: "1" }] })],
			behind: [() => json({ values: [{ hash: "2" }, { hash: "3" }] })],
			diffstat: [
				() => json({ values: [{ old: null, new: { path: "x.ts" } }] }),
			],
		});

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result).toMatchObject({
			status: "diverged",
			aheadBy: 1,
			behindBy: 2,
			changedFiles: ["x.ts"],
			headSha: HEAD,
		});
		expect(
			mockFetch.mock.calls.some(([href]) =>
				href.includes("/refs/branches/"),
			),
		).toBe(false);
	});

	it("reports behind when only the indexed commit has commits the branch lacks", async () => {
		routeFetch({
			ahead: [() => json({ values: [] })],
			behind: [() => json({ values: [{ hash: "1" }] })],
		});

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result).toMatchObject({
			status: "behind",
			aheadBy: 0,
			behindBy: 1,
		});
	});

	it("adds up commit counts across pages", async () => {
		routeFetch({
			ahead: [
				() =>
					json({
						values: [{ hash: "1" }, { hash: "2" }],
						next: `${API}/commits?page=next-token`,
					}),
				() => json({ values: [{ hash: "3" }] }),
			],
		});

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result.aheadBy).toBe(3);
		expect(result.truncated).toBe(false);
		const pages = mockFetch.mock.calls
			.map(([href]) => new URL(href))
			.filter((u) => u.searchParams.get("include") === HEAD);
		expect(pages[1]?.searchParams.get("page")).toBe("next-token");
		expect(pages[1]?.searchParams.get("exclude")).toBe(BASE);
	});

	it.each(["ahead", "behind"] as const)(
		"returns unknown when the %s commit count fails",
		async (side) => {
			routeFetch({ [side]: [() => json({}, 500)] });

			const result = await compareRepositoryCommits(
				params({ head: HEAD }),
			);

			expect(result.status).toBe("unknown");
		},
	);

	it("reports identical without listing anything when the branch is at the indexed commit", async () => {
		routeFetch({ branch: () => json({ target: { hash: BASE } }) });

		const result = await compareRepositoryCommits(params());

		expect(result).toEqual({
			status: "identical",
			aheadBy: 0,
			behindBy: 0,
			changedFiles: [],
			headSha: BASE,
			truncated: false,
		});
		expect(mockFetch).toHaveBeenCalledTimes(1);
	});

	it("follows the next page of the changed-file list", async () => {
		routeFetch({
			ahead: [() => json({ values: [{ hash: "1" }] })],
			diffstat: [
				() =>
					json({
						values: [{ old: null, new: { path: "one.ts" } }],
						next: `${API}/diffstat/${HEAD}..${BASE}?page=2`,
					}),
				() =>
					json({ values: [{ old: null, new: { path: "two.ts" } }] }),
			],
		});

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result.changedFiles).toEqual(["one.ts", "two.ts"]);
		expect(result.truncated).toBe(false);
	});

	it("marks the list truncated when a next link points elsewhere", async () => {
		routeFetch({
			ahead: [() => json({ values: [{ hash: "1" }] })],
			diffstat: [
				() =>
					json({
						values: [{ old: null, new: { path: "one.ts" } }],
						next: "https://attacker.example.com/diffstat?page=2",
					}),
			],
		});

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result.changedFiles).toEqual(["one.ts"]);
		expect(result.truncated).toBe(true);
		expect(
			mockFetch.mock.calls.some(([href]) => href.includes("attacker")),
		).toBe(false);
	});

	it("marks the list truncated at the page cap", async () => {
		const page = () =>
			json({
				values: [{ old: null, new: { path: "f.ts" } }],
				next: `${API}/diffstat/${HEAD}..${BASE}?page=2`,
			});
		routeFetch({
			ahead: [() => json({ values: [{ hash: "1" }] })],
			diffstat: Array.from({ length: 11 }, () => page),
		});

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result.truncated).toBe(true);
		const diffstatCalls = mockFetch.mock.calls.filter(([href]) =>
			href.includes("/diffstat/"),
		);
		expect(diffstatCalls).toHaveLength(10);
	});

	it.each([
		["a failed page", () => json({}, 500)],
		["a redirect", () => new Response(null, { status: 302 })],
		["invalid JSON", () => new Response("not json", { status: 200 })],
		["a page without values", () => json({ next: null })],
	])("returns unknown on %s", async (_name, failing) => {
		routeFetch({
			ahead: [() => json({ values: [] })],
			diffstat: [failing],
		});

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result.status).toBe("unknown");
		expect(result.changedFiles).toEqual([]);
	});

	it("returns unknown when the branch cannot be resolved", async () => {
		routeFetch({ branch: () => json({}, 404) });

		const result = await compareRepositoryCommits(params());

		expect(result.status).toBe("unknown");
		expect(mockFetch).toHaveBeenCalledTimes(1);
	});

	it.each([
		["no email", { email: undefined }],
		["a blank email", { email: "  " }],
		["a base that is not a commit", { base: "main" }],
		["an unsafe repository name", { repo: ".." }],
	])("returns unknown without a request for %s", async (_name, overrides) => {
		const result = await compareRepositoryCommits(params(overrides));

		expect(result.status).toBe("unknown");
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("returns unknown when a request throws", async () => {
		mockFetch.mockRejectedValue(new Error("ECONNRESET"));

		const result = await compareRepositoryCommits(params({ head: HEAD }));

		expect(result.status).toBe("unknown");
	});
});
