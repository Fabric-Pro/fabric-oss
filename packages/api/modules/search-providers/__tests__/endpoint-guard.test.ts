/**
 * SSRF guard on custom search-provider endpoints.
 *
 * Tavily, Firecrawl and Parallel accept a self-hosted `endpoint`. It is set by
 * an ordinary member and every later search POSTs to it, including searches
 * run by an AI tool with no caller present. So the write refuses internal
 * destinations, the test-connection procedure refuses them, and the providers
 * themselves fetch through the guard so a stored endpoint cannot later point
 * inside.
 */

import { ORPCError } from "@orpc/server";
import {
	FirecrawlSearchProvider,
	ParallelSearchProvider,
	TavilySearchProvider,
} from "@repo/search";
import { normalizeFirecrawlEndpoint } from "@repo/search/lib/providers/firecrawl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const upsertUser = vi.fn();
const upsertOrg = vi.fn();
const getOrganizationById = vi.fn();
const verifyMembership = vi.fn();

vi.mock("@repo/database", () => ({
	upsertUserSearchProvider: (...a: unknown[]) => upsertUser(...a),
	upsertOrganizationSearchProvider: (...a: unknown[]) => upsertOrg(...a),
	getOrganizationById: (...a: unknown[]) => getOrganizationById(...a),
}));
vi.mock("@repo/utils", () => ({
	encryptApiKey: (key: string) => `encrypted:${key}`,
	isValidApiKeyFormat: () => true,
	maskApiKey: (key: string) => `${key.slice(0, 2)}***`,
}));
vi.mock("../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: (...a: unknown[]) => verifyMembership(...a),
}));
vi.mock("../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = () => builder;
	builder.output = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		protectedProcedure: builder,
		requirePermission: () => (c: unknown) => c,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
	};
});

const lookupMock = vi.fn();
vi.mock("node:dns", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:dns")>();
	return {
		...actual,
		lookup: (...args: unknown[]) => lookupMock(...args),
	};
});

type Handler = (args: {
	input: Record<string, unknown>;
	context: { user: { id: string } };
}) => Promise<unknown>;

function handlerOf(procedure: unknown): Handler {
	return (procedure as { handler: Handler }).handler;
}

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_ALLOWED = process.env.SEARCH_PROVIDER_ALLOWED_HOSTS;

function setEnv(key: string, value: string | undefined) {
	if (value === undefined) {
		delete (process.env as Record<string, string | undefined>)[key];
	} else {
		(process.env as Record<string, string | undefined>)[key] = value;
	}
}

function resolveTo(address: string) {
	lookupMock.mockImplementation(
		(
			_hostname: string,
			_options: unknown,
			callback: (
				error: Error | null,
				addresses: { address: string; family: number }[],
			) => void,
		) => callback(null, [{ address, family: 4 }]),
	);
}

async function expectBadRequest(promise: Promise<unknown>) {
	let caught: unknown;
	try {
		await promise;
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(ORPCError);
	expect((caught as ORPCError<string, unknown>).code).toBe("BAD_REQUEST");
	expect((caught as ORPCError<string, unknown>).message).toMatch(
		/Provider endpoint rejected.*SEARCH_PROVIDER_ALLOWED_HOSTS/s,
	);
}

const BLOCKED_ENDPOINTS = [
	"http://169.254.169.254/latest/meta-data/",
	"http://127.0.0.1:7233/",
	"http://10.0.0.1/",
	"http://[::1]/",
];

beforeEach(() => {
	vi.clearAllMocks();
	lookupMock.mockReset();
	setEnv("NODE_ENV", "production");
	setEnv("SEARCH_PROVIDER_ALLOWED_HOSTS", undefined);
	getOrganizationById.mockResolvedValue({ id: "org-1" });
	verifyMembership.mockResolvedValue({ role: "admin" });
	upsertUser.mockResolvedValue({
		providerName: "tavily",
		encryptedApiKey: "encrypted:k",
		endpoint: null,
		isDefault: false,
		priority: 0,
		enabled: true,
	});
	upsertOrg.mockResolvedValue({
		providerName: "tavily",
		encryptedApiKey: "encrypted:k",
		endpoint: null,
		isDefault: false,
		priority: 0,
		enabled: true,
	});
});

afterEach(() => {
	setEnv("NODE_ENV", ORIGINAL_NODE_ENV);
	setEnv("SEARCH_PROVIDER_ALLOWED_HOSTS", ORIGINAL_ALLOWED);
	vi.unstubAllGlobals();
});

describe("procedures refuse an internal endpoint", () => {
	it.each(BLOCKED_ENDPOINTS)(
		"testProviderConnection refuses %s before creating a provider",
		async (endpoint) => {
			const fetchMock = vi.fn();
			vi.stubGlobal("fetch", fetchMock);
			const { testProviderConnection } = await import(
				"../procedures/test-provider-connection"
			);
			await expectBadRequest(
				handlerOf(testProviderConnection)({
					input: {
						providerName: "tavily",
						apiKey: "tvly-x",
						endpoint,
					},
					context: { user: { id: "u1" } },
				}),
			);
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);

	it.each(BLOCKED_ENDPOINTS)(
		"updateUserProvider refuses %s and writes nothing",
		async (endpoint) => {
			const { updateUserProvider } = await import(
				"../procedures/update-user-provider"
			);
			await expectBadRequest(
				handlerOf(updateUserProvider)({
					input: {
						providerName: "tavily",
						apiKey: "tvly-x",
						endpoint,
					},
					context: { user: { id: "u1" } },
				}),
			);
			expect(upsertUser).not.toHaveBeenCalled();
		},
	);

	it.each(BLOCKED_ENDPOINTS)(
		"updateOrganizationProvider refuses %s and writes nothing",
		async (endpoint) => {
			const { updateOrganizationProvider } = await import(
				"../procedures/update-organization-provider"
			);
			await expectBadRequest(
				handlerOf(updateOrganizationProvider)({
					input: {
						organizationId: "org-1",
						providerName: "tavily",
						apiKey: "tvly-x",
						endpoint,
					},
					context: { user: { id: "u1" } },
				}),
			);
			expect(upsertOrg).not.toHaveBeenCalled();
		},
	);

	it("still stores a public endpoint, and no endpoint at all", async () => {
		const { updateUserProvider } = await import(
			"../procedures/update-user-provider"
		);
		await handlerOf(updateUserProvider)({
			input: {
				providerName: "tavily",
				apiKey: "tvly-x",
				endpoint: "https://tavily.proxy.example.com",
			},
			context: { user: { id: "u1" } },
		});
		await handlerOf(updateUserProvider)({
			input: { providerName: "tavily", apiKey: "tvly-x" },
			context: { user: { id: "u1" } },
		});
		expect(upsertUser).toHaveBeenCalledTimes(2);
	});

	it("permits a host the operator declared", async () => {
		setEnv("SEARCH_PROVIDER_ALLOWED_HOSTS", "firecrawl.internal");
		const { updateUserProvider } = await import(
			"../procedures/update-user-provider"
		);
		await handlerOf(updateUserProvider)({
			input: {
				providerName: "firecrawl",
				apiKey: "fc-x",
				endpoint: "http://firecrawl.internal:3002/v1",
			},
			context: { user: { id: "u1" } },
		});
		expect(upsertUser).toHaveBeenCalledTimes(1);
	});
});

describe("providers fetch through the guard, so a stored endpoint cannot point inside", () => {
	const providers = [
		["tavily", (e: string) => new TavilySearchProvider("tvly-x", e)],
		["firecrawl", (e: string) => new FirecrawlSearchProvider("fc-x", e)],
		["parallel", (e: string) => new ParallelSearchProvider("pl-x", e)],
	] as const;

	for (const [name, make] of providers) {
		it(`${name}: refuses a literal internal endpoint without a request`, async () => {
			const fetchMock = vi.fn();
			vi.stubGlobal("fetch", fetchMock);
			for (const endpoint of BLOCKED_ENDPOINTS) {
				const result = await make(endpoint).testConnection();
				expect(result.success).toBe(false);
				expect(result.error).toMatch(/SEARCH_PROVIDER_ALLOWED_HOSTS/);
			}
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it(`${name}: refuses an endpoint whose hostname resolves to a private address`, async () => {
			resolveTo("10.0.0.1");
			const result = await make(
				"https://search.internal.example",
			).testConnection();
			expect(result.success).toBe(false);
			expect(result.error).toMatch(/fetch failed|Blocked outbound/);
			expect(lookupMock).toHaveBeenCalled();
		});
	}

	it("reaches the vendor's default public endpoint unchanged, with redirects refused", async () => {
		const fetchMock = vi.fn(
			async (_input: string | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ results: [] }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const result = await new TavilySearchProvider(
			"tvly-x",
		).testConnection();
		expect(result.success).toBe(true);
		const [url, init] = fetchMock.mock.calls[0];
		expect(String(url)).toBe("https://api.tavily.com/search");
		expect(init).toMatchObject({ method: "POST", redirect: "error" });
		expect(
			Object.getOwnPropertyDescriptor(init, "dispatcher")?.value,
		).toBeDefined();
	});
});

describe("Firecrawl API contract", () => {
	const page = {
		url: "https://example.com/a",
		title: "A",
		description: "Example description",
		markdown: "# A",
	};

	it.each([
		[
			"hosted v2",
			undefined,
			{ web: [page] },
			"https://api.firecrawl.dev/v2",
		],
		[
			"custom v1",
			"https://example.com/v1",
			[page],
			"https://example.com/v1",
		],
	] as const)("reads %s search results", async (_, endpoint, data, base) => {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
			Response.json({ success: true, data }),
		);
		vi.stubGlobal("fetch", fetchMock);

		const result = await new FirecrawlSearchProvider(
			"fc-example",
			endpoint,
		).search("example", { maxResults: 3 });

		expect(result.results).toMatchObject([
			{
				url: page.url,
				title: page.title,
				snippet: page.description,
				content: page.markdown,
			},
		]);
		const [url, init] = fetchMock.mock.calls[0];
		expect(String(url)).toBe(`${base}/search`);
		expect(JSON.parse(String(init.body))).toEqual({
			query: "example",
			limit: 3,
		});
	});

	it("returns no results when neither data nor data.web is an array", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({ success: true, data: { web: "invalid" } }),
			),
		);

		await expect(
			new FirecrawlSearchProvider("fc-example").search("example"),
		).resolves.toMatchObject({ results: [] });
	});

	it("requests fresh content from the hosted scrape endpoint", async () => {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
			Response.json({ success: true, data: { markdown: page.markdown } }),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			new FirecrawlSearchProvider("fc-example").retrieveContent(page.url),
		).resolves.toMatchObject({ content: page.markdown });
		const [url, init] = fetchMock.mock.calls[0];
		expect(JSON.parse(String(init.body))).toMatchObject({
			url: page.url,
			maxAge: 0,
		});
		expect(String(url)).toBe("https://api.firecrawl.dev/v2/scrape");
	});
});

describe("saved hosted Firecrawl endpoints", () => {
	it.each(["https://api.firecrawl.dev/v1", "https://API.FIRECRAWL.DEV/v1/"])(
		"uses v2 for search, content, and connection tests saved as %s",
		async (endpoint) => {
			const fetchMock = vi.fn(async (url: string, _init: RequestInit) =>
				Response.json({
					success: true,
					data: String(url).endsWith("/search")
						? { web: [] }
						: { markdown: "# Example" },
				}),
			);
			vi.stubGlobal("fetch", fetchMock);
			const provider = new FirecrawlSearchProvider(
				"fc-example",
				endpoint,
			);

			await provider.search("example");
			await expect(
				provider.retrieveContent("https://example.com"),
			).resolves.toMatchObject({ content: "# Example" });
			await expect(provider.testConnection()).resolves.toMatchObject({
				success: true,
			});

			expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
				"https://api.firecrawl.dev/v2/search",
				"https://api.firecrawl.dev/v2/scrape",
				"https://api.firecrawl.dev/v2/scrape",
			]);
			for (const [, init] of fetchMock.mock.calls) {
				expect(init.redirect).toBe("error");
			}
		},
	);
});

describe("Firecrawl endpoint normalization", () => {
	it.each([
		"http://api.firecrawl.dev/v1",
		"https://api.firecrawl.dev:8443/v1",
		"https://api.firecrawl.dev:443/v1",
		"https://example-user@api.firecrawl.dev/v1",
		"https://:example-password@api.firecrawl.dev/v1",
		"https://@api.firecrawl.dev/v1",
		"https://api.firecrawl.dev/v1?x=1",
		"https://api.firecrawl.dev/v1?",
		"https://api.firecrawl.dev/v1#example",
		"https://api.firecrawl.dev/v1#",
		"https://api.firecrawl.dev/v1/extra",
		"https://api.firecrawl.dev/example/../v1",
		"https://API.firecrawl.dev.example.com/v1",
		"https://firecrawl.example.com/v1",
		"https://api.firecrawl.dev/v2",
		"https://api.firecrawl.dev/",
		"https://api.firecrawl.dev",
		"not a URL",
		"",
	])("leaves %j exactly as saved", (endpoint) => {
		expect(normalizeFirecrawlEndpoint(endpoint)).toBe(endpoint);
	});
});
