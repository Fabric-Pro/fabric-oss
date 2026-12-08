import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getRepositoryFile,
	listRepositoryStructure,
	searchRepositoryCode,
} from "../../code-search";
import {
	getBitbucketFile,
	listBitbucketStructure,
	searchBitbucketCode,
} from "../bitbucket-code-search";

const BASE_PARAMS = {
	provider: "BITBUCKET" as const,
	owner: "example-ws",
	repo: "example-repo",
	token: "bb-token-secret",
	email: "dev@example.com",
};

const COMMIT = "a".repeat(40);
const LIST_QUERY =
	"pagelen=100&max_depth=10&fields=values.path%2Cvalues.type%2Cvalues.size%2Cnext";

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

describe("Bitbucket Cloud code search readers", () => {
	const fetchMock = vi.fn();
	// Branch-to-commit lookups; every other request goes to fetchMock.
	const branchMock = vi.fn();
	// File checks (?format=meta), answered as a normal file unless a test says otherwise.
	const metaMock = vi.fn();

	beforeEach(() => {
		vi.resetAllMocks();
		branchMock.mockImplementation(async () =>
			jsonResponse({ target: { hash: COMMIT } }),
		);
		metaMock.mockImplementation(async () =>
			jsonResponse({ type: "commit_file", attributes: [] }),
		);
		vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
			const { pathname, searchParams } = new URL(url);
			if (pathname.includes("/refs/branches/")) {
				return branchMock(url, init);
			}
			return searchParams.get("format") === "meta"
				? metaMock(url, init)
				: fetchMock(url, init);
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	describe("missing email fails closed without calling fetch", () => {
		it("getBitbucketFile returns unauthorized with 0 fetches", async () => {
			const res = await getBitbucketFile({
				...BASE_PARAMS,
				email: undefined,
				path: "README.md",
				branch: "main",
			});
			expect(res.error?.kind).toBe("unauthorized");
			expect(fetchMock).not.toHaveBeenCalled();
			expect(branchMock).not.toHaveBeenCalled();
			expect(metaMock).not.toHaveBeenCalled();
		});

		it("listBitbucketStructure returns unauthorized with 0 fetches", async () => {
			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				email: "   ",
				branch: "main",
			});
			expect(res.error?.kind).toBe("unauthorized");
			expect(fetchMock).not.toHaveBeenCalled();
			expect(branchMock).not.toHaveBeenCalled();
		});

		it("searchBitbucketCode returns unauthorized with 0 fetches", async () => {
			const res = await searchBitbucketCode({
				...BASE_PARAMS,
				email: "",
				query: "handleAuth",
			});
			expect(res.error?.kind).toBe("unauthorized");
			expect(fetchMock).not.toHaveBeenCalled();
		});
	});

	describe("getBitbucketFile", () => {
		it("reads a text file using Basic auth, URL-encoded segments, and timeout signal", async () => {
			fetchMock.mockResolvedValueOnce(
				new Response("export const ok = true;\n", {
					status: 200,
					headers: { "content-type": "text/plain" },
				}),
			);

			const res = await getBitbucketFile({
				...BASE_PARAMS,
				owner: "org workspace",
				repo: "my repo",
				branch: "feature/v2",
				path: "src/sub dir/index.ts",
			});

			expect(res.error).toBeUndefined();
			expect(res.content).toBe("export const ok = true;\n");
			expect(res.isBinary).toBe(false);
			expect(res.isTruncated).toBe(false);

			const [url, init] = fetchMock.mock.calls[0] as [
				string,
				RequestInit,
			];
			expect(url).toBe(
				`https://api.bitbucket.org/2.0/repositories/org%20workspace/my%20repo/src/${COMMIT}/src/sub%20dir/index.ts`,
			);
			const [lookupUrl, lookupInit] = branchMock.mock.calls[0] as [
				string,
				RequestInit,
			];
			expect(lookupUrl).toBe(
				"https://api.bitbucket.org/2.0/repositories/org%20workspace/my%20repo/refs/branches/feature%2Fv2?fields=target.hash",
			);
			expect(lookupInit.headers).toEqual(init.headers);
			expect(lookupInit.redirect).toBe("manual");
			expect(lookupInit.signal).toBeInstanceOf(AbortSignal);
			const expectedAuth = `Basic ${Buffer.from("dev@example.com:bb-token-secret").toString("base64")}`;
			expect((init.headers as Record<string, string>).Authorization).toBe(
				expectedAuth,
			);
			expect(init.signal).toBeInstanceOf(AbortSignal);
		});

		it("resolves the repository default branch when branch is omitted", async () => {
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({ mainbranch: { name: "master" } }),
				)
				.mockResolvedValueOnce(
					new Response("hello", {
						status: 200,
						headers: { "content-type": "text/plain" },
					}),
				);

			const res = await getBitbucketFile({
				...BASE_PARAMS,
				path: "README.md",
			});

			expect(res.error).toBeUndefined();
			expect(res.content).toBe("hello");
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(fetchMock.mock.calls[0][0]).toBe(
				"https://api.bitbucket.org/2.0/repositories/example-ws/example-repo",
			);
			expect(fetchMock.mock.calls[1][0]).toBe(
				`https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/src/${COMMIT}/README.md`,
			);
			expect(branchMock.mock.calls[0][0]).toBe(
				"https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/refs/branches/master?fields=target.hash",
			);
		});

		it("marks binary files containing NUL bytes as isBinary", async () => {
			fetchMock.mockResolvedValueOnce(
				new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00]), {
					status: 200,
					headers: { "content-type": "application/octet-stream" },
				}),
			);

			const res = await getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path: "logo.png",
			});

			expect(res.error).toBeUndefined();
			expect(res.isBinary).toBe(true);
			expect(res.content).toBe("");
			expect(res.size).toBe(5);
		});

		it("truncates files larger than 100 KB", async () => {
			const large = "a".repeat(120 * 1024);
			metaMock.mockResolvedValueOnce(
				jsonResponse({ type: "commit_file", size: large.length }),
			);
			fetchMock.mockResolvedValueOnce(
				new Response(large, {
					status: 200,
					headers: { "content-type": "text/plain" },
				}),
			);

			const res = await getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path: "big.txt",
			});

			expect(res.error).toBeUndefined();
			expect(res.isTruncated).toBe(true);
			expect(res.content.length).toBe(100 * 1024);
			expect(res.size).toBe(120 * 1024);
		});

		it.each([
			[{ type: "commit_directory" }, "dir"],
			[{ type: "commit_file", attributes: ["link"] }, "symlink"],
			[{ type: "commit_file", attributes: "link" }, "symlink"],
			[{ type: "commit_file", attributes: "subrepository" }, "submodule"],
			[
				{ type: "commit_file", attributes: ["subrepository"] },
				"submodule",
			],
		])("reports %j as %s without reading it", async (meta, objectType) => {
			metaMock.mockResolvedValueOnce(jsonResponse(meta));
			const res = await getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path: "src",
			});
			expect(res.error).toMatchObject({ kind: "not_a_file", objectType });
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it.each([null, {}, { type: "other" }, { attributes: [] }])(
			"reads nothing when the file check returns %j",
			async (meta) => {
				metaMock.mockResolvedValueOnce(jsonResponse(meta));
				const res = await getBitbucketFile({
					...BASE_PARAMS,
					branch: "main",
					path: "a.ts",
				});
				expect(res.error?.kind).toBe("request_failed");
				expect(res.error?.message).toContain("did not confirm");
				expect(fetchMock).not.toHaveBeenCalled();
			},
		);

		it.each([{ pagelen: 10, values: [] }, { type: "commit_directory" }])(
			"reads the JSON file %j as a file",
			async (json) => {
				fetchMock.mockResolvedValueOnce(jsonResponse(json));
				const res = await getBitbucketFile({
					...BASE_PARAMS,
					branch: "main",
					path: "data.json",
				});
				expect(res.error).toBeUndefined();
				expect(JSON.parse(res.content)).toEqual(json);
				const source = String(fetchMock.mock.calls[0][0]);
				expect(metaMock.mock.calls[0][0]).toBe(`${source}?format=meta`);
			},
		);

		it.each([
			[301, "request_failed"],
			[403, "forbidden"],
			[404, "not_found"],
			[503, "provider_error"],
		])("stops when the file check returns %i", async (status, kind) => {
			metaMock.mockResolvedValueOnce(
				new Response("SECRET_PROVIDER_BODY", { status }),
			);
			const res = await getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path: "a.ts",
			});
			expect(res.error).toMatchObject({ kind, status });
			expect(res.error?.message).not.toContain("SECRET");
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("stops downloading a large file and keeps whole characters", async () => {
			const chunk = new TextEncoder().encode(`${"é".repeat(32 * 1024)}a`);
			let sent = 0;
			const cancel = vi.fn();
			const body = new ReadableStream<Uint8Array>({
				pull(controller) {
					sent += 1;
					controller.enqueue(chunk);
					if (sent === 50) {
						controller.close();
					}
				},
				cancel,
			});
			metaMock.mockResolvedValueOnce(
				jsonResponse({ type: "commit_file", size: 300_000_000 }),
			);
			fetchMock.mockResolvedValueOnce(new Response(body));
			const res = await getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path: "huge.txt",
			});
			expect(res).toMatchObject({ isTruncated: true, size: 300_000_000 });
			expect(Buffer.byteLength(res.content)).toBeLessThanOrEqual(
				100 * 1024,
			);
			expect(Buffer.byteLength(res.content)).toBeGreaterThan(
				100 * 1024 - 4,
			);
			expect(res.content).not.toContain("\uFFFD");
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(sent).toBeLessThan(5);
		});

		it("keeps a file of exactly 100 KB, its BOM and an empty file", async () => {
			const exact = `\uFEFF${"a".repeat(100 * 1024 - 3)}`;
			for (const text of [exact, ""]) {
				fetchMock.mockResolvedValueOnce(new Response(text));
				const res = await getBitbucketFile({
					...BASE_PARAMS,
					branch: "main",
					path: "a.txt",
				});
				expect(res.error).toBeUndefined();
				expect(res).toMatchObject({
					content: text,
					isTruncated: false,
				});
			}
		});

		it("reports a download that fails partway as an error", async () => {
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("partial"));
				},
				pull(controller) {
					controller.error(new Error("bb-token-secret"));
				},
			});
			fetchMock.mockResolvedValueOnce(new Response(body));
			const res = await getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path: "a.txt",
			});
			expect(res.error?.kind).toBe("request_failed");
			expect(res.error?.message).not.toContain("bb-token-secret");
			expect(res.content).toBe("");
		});

		it("uses one 10-second limit for every request", async () => {
			const timeout = vi.spyOn(AbortSignal, "timeout");
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({ mainbranch: { name: "main" } }),
				)
				.mockResolvedValueOnce(new Response("ok"));
			const res = await getBitbucketFile({
				...BASE_PARAMS,
				path: "a.txt",
			});
			expect(res.error).toBeUndefined();
			expect(res.content).toBe("ok");
			expect(timeout).toHaveBeenCalledTimes(1);
			expect(timeout).toHaveBeenCalledWith(10_000);
			const signals = [
				...fetchMock.mock.calls,
				...branchMock.mock.calls,
				...metaMock.mock.calls,
			].map(([, init]) => (init as RequestInit).signal);
			expect(signals).toHaveLength(4);
			for (const signal of signals) {
				expect(signal).toBe(timeout.mock.results[0].value);
			}
			timeout.mockRestore();
		});

		it.each([
			[401, "unauthorized"],
			[403, "forbidden"],
			[404, "request_failed"],
			[429, "rate_limited"],
			[503, "provider_error"],
		] as const)(
			"classifies HTTP %i as %s without leaking provider body",
			async (status, expectedKind) => {
				fetchMock.mockResolvedValueOnce(
					new Response("SECRET_PROVIDER_BODY_LEAK", { status }),
				);

				const res = await getBitbucketFile({
					...BASE_PARAMS,
					branch: "main",
					path: "src/a.ts",
				});

				expect(res.error?.kind).toBe(expectedKind);
				expect(res.error?.status).toBe(status);
				expect(res.error?.message).not.toContain(
					"SECRET_PROVIDER_BODY_LEAK",
				);
			},
		);
	});

	describe("listBitbucketStructure", () => {
		it("follows pinned next links and maps files and directories", async () => {
			metaMock.mockResolvedValueOnce(
				jsonResponse({ type: "commit_directory" }),
			);
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{
								path: "src/index.ts",
								type: "commit_file",
								size: 42,
							},
							{ path: "src/lib", type: "commit_directory" },
						],
						next: `https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/src/${COMMIT}/src?pagelen=100&page=2`,
					}),
				)
				.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{
								path: "src/app.ts",
								type: "commit_file",
								size: 120,
							},
						],
					}),
				);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				directory: "src",
			});

			expect(res.error).toBeUndefined();
			expect(res.truncated).toBe(false);
			expect(res.totalFiles).toBe(2);
			expect(res.totalDirectories).toBe(1);
			expect(res.entries).toEqual([
				{ path: "src/index.ts", type: "file", size: 42 },
				{ path: "src/lib", type: "directory" },
				{ path: "src/app.ts", type: "file", size: 120 },
			]);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(metaMock).toHaveBeenCalledTimes(1);
		});

		it("refuses to follow a next link on another host and marks truncated", async () => {
			fetchMock.mockResolvedValueOnce(
				jsonResponse({
					values: [
						{ path: "README.md", type: "commit_file", size: 10 },
					],
					next: "https://evil.example.com/2.0/steal-token",
				}),
			);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});

			expect(res.error).toBeUndefined();
			expect(res.truncated).toBe(true);
			expect(res.truncationMessage).toContain("unexpected data");
			expect(res.entries).toHaveLength(1);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it("classifies HTTP errors cleanly", async () => {
			fetchMock.mockResolvedValueOnce(
				new Response("nope", { status: 403 }),
			);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});

			expect(res.error?.kind).toBe("forbidden");
			expect(res.entries).toEqual([]);
		});

		it("skips the folder meta check for the repository root and returns a valid empty folder", async () => {
			fetchMock.mockResolvedValueOnce(jsonResponse({ values: [] }));
			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(res).toEqual({
				entries: [],
				totalFiles: 0,
				totalDirectories: 0,
				truncated: false,
			});
			expect(metaMock).not.toHaveBeenCalled();
		});

		it.each([{ type: "commit_file" }, null, {}, { type: "other" }])(
			"returns an error when the folder meta check returns %j",
			async (meta) => {
				metaMock.mockResolvedValueOnce(jsonResponse(meta));
				const res = await listBitbucketStructure({
					...BASE_PARAMS,
					branch: "main",
					directory: "src/index.ts",
				});
				expect(res.error?.kind).toBe("request_failed");
				expect(res.error?.message).toContain("folder");
				expect(fetchMock).not.toHaveBeenCalled();
			},
		);

		it.each([
			[1, "1"],
			[3, "3"],
			[0, "1"],
			[50, "10"],
			[Number.NaN, "10"],
		])(
			"lists %s levels deep when asked (max_depth=%s)",
			async (maxDepth, expected) => {
				fetchMock.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{ path: "README.md", type: "commit_file", size: 5 },
						],
					}),
				);

				const res = await listBitbucketStructure({
					...BASE_PARAMS,
					branch: "main",
					maxDepth,
				});

				expect(res.entries).toHaveLength(1);
				expect(
					new URL(
						String(fetchMock.mock.calls[0][0]),
					).searchParams.get("max_depth"),
				).toBe(expected);
			},
		);

		it("returns the folders of a folders-only root at one level, marked as depth-limited", async () => {
			fetchMock.mockResolvedValueOnce(
				jsonResponse({
					values: [
						{ path: "services", type: "commit_directory" },
						{ path: "docs", type: "commit_directory" },
					],
				}),
			);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				maxDepth: 1,
			});

			expect(res.error).toBeUndefined();
			expect(res.entries.map((entry) => entry.type)).toEqual([
				"directory",
				"directory",
			]);
			expect(res.truncated).toBe(true);
		});

		it("does not retry a one-level listing that answers HTTP 555", async () => {
			fetchMock.mockResolvedValueOnce(
				new Response("too big", { status: 555 }),
			);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				maxDepth: 1,
			});

			expect(res.error).toBeDefined();
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it("retries once with max_depth=1 on HTTP 555 and succeeds", async () => {
			fetchMock
				.mockResolvedValueOnce(new Response("too big", { status: 555 }))
				.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{ path: "README.md", type: "commit_file", size: 5 },
							{ path: "src", type: "commit_directory" },
						],
					}),
				);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});

			expect(res.error).toBeUndefined();
			expect(res.entries).toHaveLength(2);
			// Directory at depth 1 reaches the active depth limit (1).
			expect(res.truncated).toBe(true);
			expect(res.truncationMessage).toContain("depth limit");
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(
				new URL(String(fetchMock.mock.calls[0][0])).searchParams.get(
					"max_depth",
				),
			).toBe("10");
			expect(
				new URL(String(fetchMock.mock.calls[1][0])).searchParams.get(
					"max_depth",
				),
			).toBe("1");
		});

		it("returns an error when HTTP 555 fails twice", async () => {
			fetchMock
				.mockResolvedValueOnce(new Response("too big", { status: 555 }))
				.mockResolvedValueOnce(
					new Response("still big", { status: 555 }),
				);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});

			expect(res.error?.kind).toBe("provider_error");
			expect(res.error?.status).toBe(555);
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});

		it("keeps earlier items and marks incomplete when a later page fails or times out", async () => {
			const page2 = `https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/src/${COMMIT}/?page=2`;
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{ path: "a.ts", type: "commit_file", size: 1 },
						],
						next: page2,
					}),
				)
				.mockResolvedValueOnce(new Response("boom", { status: 502 }));

			const failedLater = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(failedLater.error).toBeUndefined();
			expect(failedLater.entries).toHaveLength(1);
			expect(failedLater.truncated).toBe(true);
			expect(failedLater.truncationMessage).toContain("later page");

			const controller = new AbortController();
			const timeoutSpy = vi
				.spyOn(AbortSignal, "timeout")
				.mockReturnValueOnce(controller.signal);
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{ path: "a.ts", type: "commit_file", size: 1 },
						],
						next: page2,
					}),
				)
				.mockImplementationOnce(async () => {
					controller.abort(new Error("timed out"));
					throw new Error("timed out");
				});

			const timedOutLater = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			timeoutSpy.mockRestore();
			expect(timedOutLater.error).toBeUndefined();
			expect(timedOutLater.entries).toHaveLength(1);
			expect(timedOutLater.truncated).toBe(true);
			expect(timedOutLater.truncationMessage).toContain("timed out");
		});

		it("uses one 15-second AbortSignal across branch lookup, folder meta, and pages", async () => {
			const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
			metaMock.mockResolvedValueOnce(
				jsonResponse({ type: "commit_directory" }),
			);
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({ mainbranch: { name: "feature/tree" } }),
				)
				.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{ path: "src/a.ts", type: "commit_file", size: 1 },
						],
					}),
				);

			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				directory: "src",
			});

			expect(res.error).toBeUndefined();
			expect(timeoutSpy).toHaveBeenCalledTimes(1);
			expect(timeoutSpy).toHaveBeenCalledWith(15_000);
			const expectedSignal = timeoutSpy.mock.results[0].value;
			const signals = [
				...fetchMock.mock.calls,
				...branchMock.mock.calls,
				...metaMock.mock.calls,
			].map(([, init]) => (init as RequestInit).signal);
			expect(signals).toHaveLength(4);
			for (const sig of signals) {
				expect(sig).toBe(expectedSignal);
			}
			timeoutSpy.mockRestore();
		});

		it("handles exactly 1,000 items as complete and 1,001 items as truncated", async () => {
			const makePage = (offset: number, count: number, next?: string) =>
				jsonResponse({
					values: Array.from({ length: count }, (_, idx) => ({
						path: `file-${offset + idx}.ts`,
						type: "commit_file",
						size: 1,
					})),
					...(next ? { next } : {}),
				});

			const base = `https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/src/${COMMIT}/`;
			for (let p = 0; p < 10; p += 1) {
				fetchMock.mockResolvedValueOnce(
					makePage(
						p * 100,
						100,
						p < 9 ? `${base}?page=${p + 2}` : undefined,
					),
				);
			}
			const exact = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(exact.error).toBeUndefined();
			expect(exact.entries).toHaveLength(1000);
			expect(exact.truncated).toBe(false);
			expect(exact.truncationMessage).toBeUndefined();

			for (let p = 0; p < 10; p += 1) {
				fetchMock.mockResolvedValueOnce(
					makePage(p * 100, 100, `${base}?page=${p + 2}`),
				);
			}
			const more = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(more.error).toBeUndefined();
			expect(more.entries).toHaveLength(1000);
			expect(more.truncated).toBe(true);
			expect(more.truncationMessage).toContain("item or page limit");
		});

		it("marks depth-limit folders as incomplete, skips invalid items, and rejects oversized JSON (>1 MB)", async () => {
			fetchMock.mockResolvedValueOnce(
				jsonResponse({
					values: [
						{
							path: "a/b/c/d/e/f/g/h/i/deep",
							type: "commit_directory",
						},
					],
				}),
			);
			const deep = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(deep.error).toBeUndefined();
			expect(deep.truncated).toBe(true);
			expect(deep.truncationMessage).toContain("depth limit");

			metaMock.mockResolvedValueOnce(
				jsonResponse({ type: "commit_directory" }),
			);
			fetchMock.mockResolvedValueOnce(
				jsonResponse({
					values: [
						{ path: "src/ok.ts", type: "commit_file", size: 1 },
						{
							path: "other/outside.ts",
							type: "commit_file",
							size: 1,
						},
						{ path: "src/bad", type: "unknown_type" },
					],
				}),
			);
			const filtered = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				directory: "src",
			});
			expect(filtered.error).toBeUndefined();
			expect(filtered.entries).toEqual([
				{ path: "src/ok.ts", type: "file", size: 1 },
			]);
			expect(filtered.truncated).toBe(true);
			expect(filtered.truncationMessage).toContain("unexpected data");

			const hugeJson = JSON.stringify({
				values: [
					{
						path: "a".repeat(1024 * 1024 + 100),
						type: "commit_file",
					},
				],
			});
			fetchMock.mockResolvedValueOnce(new Response(hugeJson));
			const oversized = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(oversized.error?.kind).toBe("request_failed");
			expect(oversized.error?.message).toContain("too large");
		});
	});

	describe("incomplete and invalid folder listings", () => {
		const LIST_URL = `https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/src/${COMMIT}/`;
		const file = (path: string) => ({ path, type: "commit_file", size: 1 });
		const folder = (path: string) => ({ path, type: "commit_directory" });
		const page = (values: unknown[], next?: string) =>
			jsonResponse({
				values,
				...(next ? { next: `${LIST_URL}?page=${next}` } : {}),
			});
		const status = (code: number) =>
			new Response("SECRET", { status: code });
		const brokenBody = (onRead?: () => void) =>
			new Response(
				new ReadableStream({
					pull(controller) {
						onRead?.();
						controller.error(new Error("SECRET"));
					},
				}),
			);
		const list = (directory?: string) =>
			listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				directory,
			});
		const readFile = (path = "a.ts") =>
			getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path,
			});

		beforeEach(() => {
			metaMock.mockImplementation(async () =>
				jsonResponse({ type: "commit_directory" }),
			);
		});

		it("returns an error when the first page's body fails", async () => {
			fetchMock.mockResolvedValueOnce(brokenBody());
			const res = await list();
			expect(res.error?.kind).toBe("request_failed");
			expect(res.error?.message).not.toContain("SECRET");
		});

		it.each([
			["body failure", () => brokenBody(), "later page"],
			["404", () => status(404), "later page"],
			["555", () => status(555), "later page"],
			["invalid JSON", () => new Response("{"), "unexpected data"],
			["missing values", () => jsonResponse({}), "unexpected data"],
		])("keeps earlier items after a later %s", async (_, last, message) => {
			fetchMock
				.mockResolvedValueOnce(page([file("a.ts")], "2"))
				.mockResolvedValueOnce(last());
			const res = await list();
			expect(res.error).toBeUndefined();
			expect(res).toMatchObject({ totalFiles: 1, truncated: true });
			expect(res.truncationMessage).toContain(message);
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});

		it("keeps earlier items when a later page times out mid-download", async () => {
			const controller = new AbortController();
			const timeout = vi
				.spyOn(AbortSignal, "timeout")
				.mockReturnValueOnce(controller.signal);
			fetchMock
				.mockResolvedValueOnce(page([file("a.ts")], "2"))
				.mockResolvedValueOnce(brokenBody(() => controller.abort()));
			const res = await list();
			timeout.mockRestore();
			expect(res.entries).toHaveLength(1);
			expect(res.truncationMessage).toContain("timed out");
		});

		it.each([
			["folder", "src", () => [status(404)]],
			["retry", "src", () => [status(555), status(404)]],
			["repository root", undefined, () => [status(404)]],
			["empty first page", undefined, () => [page([], "2"), status(404)]],
		])(
			"never reports a listing 404 as missing: %s",
			async (_, dir, get) => {
				for (const response of get()) {
					fetchMock.mockResolvedValueOnce(response);
				}
				const res = await list(dir);
				expect(res.error).toMatchObject({
					kind: "request_failed",
					status: 404,
				});
			},
		);

		it("keeps the retry's depth on later pages and reports the page failure", async () => {
			fetchMock
				.mockResolvedValueOnce(status(555))
				.mockResolvedValueOnce(page([folder("src")], "2"))
				.mockResolvedValueOnce(status(502));
			const res = await list();
			expect(res.entries).toHaveLength(1);
			expect(res.truncationMessage).toContain("later page");
			expect(fetchMock.mock.calls[2][0]).toBe(
				`${LIST_URL}?${LIST_QUERY.replace("max_depth=10", "max_depth=1")}&page=2`,
			);
		});

		it.each([
			[9, false],
			[10, true],
		])(
			"counts depth %i from the chosen folder",
			async (depth, truncated) => {
				fetchMock.mockResolvedValueOnce(
					page([folder(`src${"/d".repeat(depth)}`)]),
				);
				const res = await list("src");
				expect(res.entries).toHaveLength(1);
				expect(res.truncated).toBe(truncated);
			},
		);

		it("stops after 10 pages, even below 1,000 items", async () => {
			let count = 0;
			fetchMock.mockImplementation(async () => {
				count += 1;
				return page([file(`${count}.ts`)], String(count + 1));
			});
			const res = await list();
			expect(fetchMock).toHaveBeenCalledTimes(10);
			expect(res).toMatchObject({ totalFiles: 10, truncated: true });
			expect(res.truncationMessage).toContain("item or page limit");
		});

		it("leaves out item 1,001 and marks the list incomplete", async () => {
			fetchMock.mockResolvedValueOnce(
				page(
					Array.from({ length: 1001 }, (_, idx) =>
						file(`file-${idx}.ts`),
					),
				),
			);
			const res = await list();
			expect(res.error).toBeUndefined();
			expect(res.entries).toHaveLength(1000);
			expect(res.truncated).toBe(true);
			expect(res.truncationMessage).toContain("item or page limit");
		});

		it.each([
			null,
			file("src-other/x.ts"),
			file("src/../x.ts"),
			file("src/a\nb.ts"),
			folder("src"),
		])("returns an error when the only item is %j", async (item) => {
			fetchMock.mockResolvedValueOnce(page([item]));
			const res = await list("src");
			expect(res.entries).toEqual([]);
			expect(res.error?.message).toContain("unexpected data");
		});

		it.each([null, {}, { values: {} }])(
			"returns an error when the first page is %j",
			async (body) => {
				fetchMock.mockResolvedValueOnce(jsonResponse(body));
				const res = await list();
				expect(res.error?.message).toContain("invalid folder listing");
			},
		);

		it("rejects oversized JSON (>1 MB) on folder meta, file meta, and branch lookup", async () => {
			const huge = async () =>
				new Response(JSON.stringify({ pad: "a".repeat(1024 * 1024) }));
			metaMock.mockImplementation(huge);
			const results = [await list("src"), await readFile()];
			branchMock.mockImplementation(huge);
			results.push(await list());
			for (const { error } of results) {
				expect(error?.message).toContain("too large");
			}
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it.each([
			[301, "request_failed"],
			[403, "forbidden"],
			[404, "not_found"],
			[503, "provider_error"],
		])("stops when the folder check returns %i", async (code, kind) => {
			metaMock.mockResolvedValueOnce(status(code));
			const res = await list("src");
			expect(res.error).toMatchObject({ kind, status: code });
			expect(metaMock.mock.calls[0][1].redirect).toBe("manual");
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("stops when the folder check throws", async () => {
			metaMock.mockRejectedValueOnce(new Error("SECRET"));
			const res = await list("src");
			expect(res.error?.kind).toBe("request_failed");
			expect(res.error?.message).not.toContain("SECRET");
			expect(fetchMock).not.toHaveBeenCalled();
		});
	});

	describe("searchBitbucketCode", () => {
		const SEARCH_URL =
			"https://api.bitbucket.org/2.0/workspaces/example-ws/codesearch";
		const REPO_LINK = "https://bitbucket.org/example-ws/example-repo";
		const REPO_FILTER = { attribute: "repository", eq: "example-repo" };
		// These follow Bitbucket's documented response.
		const match = (path: string, extra: Record<string, unknown> = {}) => ({
			path,
			name: path.split("/").pop(),
			language: "typescript",
			url: `${REPO_LINK}/src/${COMMIT}/${path}`,
			repositoryId: "repo-1",
			version: COMMIT,
			matched_chunks: [{ source_code: `match in ${path}` }],
			...extra,
		});
		const searchPage = (
			files: unknown[],
			cursor?: string,
			extra: Record<string, unknown> = {},
		) =>
			jsonResponse({
				id: `request-${cursor}`,
				repositories: [],
				matched_files: files,
				pagination: cursor
					? { has_more: true, next_cursor: cursor }
					: { has_more: false },
				...extra,
			});
		const search = (params: Record<string, unknown> = {}) =>
			searchBitbucketCode({ ...BASE_PARAMS, query: "login", ...params });
		const sentBody = (call: number) =>
			JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body));
		const brokenBody = (onRead?: () => void) =>
			new Response(
				new ReadableStream({
					pull(controller) {
						onRead?.();
						controller.error(new Error("SECRET"));
					},
				}),
			);

		it("sends Bitbucket's documented request on every page", async () => {
			const timeout = vi.spyOn(AbortSignal, "timeout");
			fetchMock
				.mockResolvedValueOnce(searchPage([match("src/a.ts")], "c1"))
				.mockResolvedValueOnce(searchPage([match("src/b.ts")]));
			const res = await search({
				query: " repo:other-repo OR login ",
				maxResults: 2.9,
			});

			expect(res.error).toBeUndefined();
			expect(res.results).toEqual(
				["a.ts", "b.ts"].map((fileName) => ({
					filePath: `src/${fileName}`,
					fileName,
					repository: "example-ws/example-repo",
					htmlUrl: `${REPO_LINK}/src/${COMMIT}/src/${fileName}`,
					matchedSnippets: [`match in src/${fileName}`],
				})),
			);
			expect(res.notice).toContain("default branch");
			expect(res.notice).not.toContain("may be missing");
			const body = {
				query: {
					search_term: "repo:other-repo OR login",
					filters: REPO_FILTER,
				},
				config: { max_results: 2 },
			};
			expect(sentBody(0)).toEqual(body);
			expect(sentBody(1)).toEqual({
				...body,
				request_id: "request-c1",
				pagination: { next_cursor: "c1" },
			});
			expect(timeout.mock.calls).toEqual([[10_000]]);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			for (const [url, init] of fetchMock.mock.calls) {
				expect(url).toBe(SEARCH_URL);
				expect(init).toMatchObject({
					method: "POST",
					redirect: "manual",
					headers: {
						Authorization: `Basic ${Buffer.from("dev@example.com:bb-token-secret").toString("base64")}`,
						"Content-Type": "application/json",
					},
				});
				expect(init.signal).toBe(timeout.mock.results[0].value);
			}
			timeout.mockRestore();
		});

		const PATH_FILTER = {
			or: [
				{ attribute: "path", wildcard: "src/auth" },
				{ attribute: "path", wildcard: "src/auth/*" },
			],
		};
		const LANGUAGE_FILTER = { attribute: "language", eq: "typescript" };
		it.each([
			[{ path: "/", language: " " }, REPO_FILTER],
			[{ path: "/src//auth/" }, { and: [REPO_FILTER, PATH_FILTER] }],
			[
				{ language: " typescript " },
				{ and: [REPO_FILTER, LANGUAGE_FILTER] },
			],
			[
				{ path: "src/auth", language: "typescript" },
				{ and: [REPO_FILTER, PATH_FILTER, LANGUAGE_FILTER] },
			],
		])("builds the filters for %j", async (params, filters) => {
			fetchMock.mockResolvedValueOnce(searchPage([]));
			await search(params);
			expect(sentBody(0).query.filters).toEqual(filters);
		});

		it.each([
			[undefined, 10],
			[Number.NaN, 10],
			[-5, 1],
			[0.5, 1],
			[99, 30],
		])("turns maxResults %s into %i", async (maxResults, expected) => {
			fetchMock.mockResolvedValueOnce(searchPage([]));
			await search({ maxResults });
			expect(sentBody(0).config).toEqual({ max_results: expected });
		});

		it.each([
			{ query: "   " },
			{ query: "a".repeat(1025) },
			{ owner: "ws/other" },
			{ owner: ".." },
			{ repo: ".." },
			{ path: "src/../secret" },
			{ path: "src/*.ts" },
			{ path: "src/a?b" },
			{ path: "a".repeat(4097) },
		])("sends nothing for unsafe or invalid input", async (params) => {
			const res = await search(params);
			expect(res.error?.kind).toBe("request_failed");
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("leaves out files outside the path without calling it a failure", async () => {
			fetchMock
				.mockResolvedValueOnce(
					searchPage([
						match("src/ab/file.ts"),
						match("src/ab-old/file.ts"),
						match("old/src/ab/file.ts"),
					]),
				)
				.mockResolvedValueOnce(searchPage([match("old/src/ab/x.ts")]));
			const some = await search({ path: "src/ab" });
			expect(some.results.map((r) => r.filePath)).toEqual([
				"src/ab/file.ts",
			]);
			expect(some.notice).not.toContain("may be missing");

			const none = await search({ path: "src/ab" });
			expect(none.error).toBeUndefined();
			expect(none.results).toEqual([]);
			expect(none.notice).toContain("does not prove");
		});

		const linkTo = (link: string) =>
			match("src/a.ts", { url: `${link}/src/${COMMIT}/src/a.ts` });
		const unverifiedResults: Array<[string, unknown]> = [
			["null", null],
			["another repo", linkTo("https://bitbucket.org/example-ws/other")],
			[
				"another workspace",
				linkTo("https://bitbucket.org/other/example-repo"),
			],
			[
				"another website",
				linkTo("https://evil.example.com/example-ws/example-repo"),
			],
			["HTTP", linkTo("http://bitbucket.org/example-ws/example-repo")],
			[
				"another port",
				linkTo("https://bitbucket.org:8443/example-ws/example-repo"),
			],
			[
				"URL credentials",
				linkTo("https://u:p@bitbucket.org/example-ws/example-repo"),
			],
			[
				"a URL username",
				linkTo("https://u@bitbucket.org/example-ws/example-repo"),
			],
			[
				"an encoded slash in the workspace",
				linkTo("https://bitbucket.org/x%2Fexample-ws/example-repo"),
			],
			["a bad URL", match("src/a.ts", { url: "not a url" })],
			[
				"a bad URL encoding",
				match("%ZZ", { url: `${REPO_LINK}/src/${COMMIT}/%ZZ` }),
			],
			[
				"not a file link",
				match("src/a.ts", {
					url: `${REPO_LINK}/raw/${COMMIT}/src/a.ts`,
				}),
			],
			["another commit", match("src/a.ts", { version: "b".repeat(40) })],
			[
				"a short commit",
				match("src/a.ts", {
					version: "abc",
					url: `${REPO_LINK}/src/abc/src/a.ts`,
				}),
			],
			["another path", match("src/a.ts", { path: "src/b.ts" })],
			[
				"a control character",
				match("a\nb", { url: `${REPO_LINK}/src/${COMMIT}/a%0Ab` }),
			],
			["a line separator", match("a\u2028b")],
			["a very long path", match("a".repeat(4097))],
			[
				"a missing path",
				match("", { url: `${REPO_LINK}/src/${COMMIT}/` }),
			],
			["another branch", match("src/a.ts", { is_default_branch: false })],
		];
		it.each(unverifiedResults)("drops a result with %s", async (_, bad) => {
			fetchMock
				.mockResolvedValueOnce(searchPage([bad]))
				.mockResolvedValueOnce(searchPage([bad, match("ok.ts")]));
			const alone = await search();
			expect(alone.results).toEqual([]);
			expect(alone.error?.message).toContain("could not be verified");

			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const mixed = await search();
			expect(mixed.results.map((r) => r.filePath)).toEqual(["ok.ts"]);
			expect(mixed.notice).toContain("may be missing");
			expect(warn.mock.calls).toEqual([
				[
					"[bitbucket-code-search] Dropped unverified results",
					{ count: 1 },
				],
			]);
			warn.mockRestore();
		});

		it("accepts different capital letters and encodes the link", async () => {
			const path = "src/my file#1.ts";
			fetchMock.mockResolvedValueOnce(
				searchPage([
					match(path, {
						version: COMMIT.toUpperCase(),
						url: `https://bitbucket.org/Example-WS/EXAMPLE-repo/src/${COMMIT}/src/my%20file%231.ts?at=main#lines-1`,
						is_default_branch: true,
					}),
				]),
			);
			const res = await search();
			expect(res.results[0]).toMatchObject({
				filePath: path,
				repository: "example-ws/example-repo",
				htmlUrl: `${REPO_LINK}/src/${COMMIT}/src/my%20file%231.ts`,
			});
		});

		it("combines one file's previews but never mixes commits", async () => {
			const chunks = (...texts: string[]) => ({
				matched_chunks: texts.map((source_code) => ({ source_code })),
			});
			const other = "b".repeat(40);
			fetchMock
				.mockResolvedValueOnce(
					searchPage([
						match("a.ts", chunks("one", "two")),
						match("a.ts", chunks("two", "three", "four")),
						match("b.ts", { matched_chunks: [null, {}, 7] }),
					]),
				)
				.mockResolvedValueOnce(
					searchPage([
						match("a.ts", chunks("one")),
						match("a.ts", {
							...chunks("other version"),
							version: other,
							url: `${REPO_LINK}/src/${other}/a.ts`,
						}),
					]),
				);
			const combined = await search({ maxResults: 2 });
			expect(combined.results.map((r) => r.matchedSnippets)).toEqual([
				["one", "two", "three"],
				[],
			]);
			expect(combined.notice).not.toContain("may be missing");

			const mixed = await search();
			expect(mixed.results[0].matchedSnippets).toEqual(["one"]);
			expect(mixed.notice).toContain("may be missing");
		});

		it("marks shortened previews without splitting an emoji", async () => {
			const marker = "\n… (preview shortened)";
			const kept = 1500 - marker.length;
			const exact = "a".repeat(1500);
			fetchMock.mockResolvedValueOnce(
				searchPage([
					match("a.ts", {
						matched_chunks: [
							{ source_code: exact },
							{ source_code: `b${exact}` },
							{
								source_code: `${"a".repeat(kept - 1)}😀${exact}`,
							},
						],
					}),
				]),
			);
			const previews = (await search()).results[0].matchedSnippets;
			expect(previews).toEqual([
				exact,
				`b${"a".repeat(kept - 1)}${marker}`,
				`${"a".repeat(kept - 1)}${marker}`,
			]);
			for (const preview of previews) {
				expect(preview.length).toBeLessThanOrEqual(1500);
			}
		});

		it.each([
			["another page", () => searchPage([match("a.ts")], "c1"), true],
			[
				"another file",
				() => searchPage([match("a.ts"), match("b.ts")]),
				true,
			],
			["nothing else", () => searchPage([match("a.ts")]), false],
		])("stops at the limit with %s", async (_, response, missing) => {
			fetchMock.mockResolvedValueOnce(response());
			const res = await search({ maxResults: 1 });
			expect(res.results).toHaveLength(1);
			expect(res.notice?.includes("may be missing")).toBe(missing);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		const laterPageFailures: Array<[string, () => Response]> = [
			["HTTP error", () => new Response("SECRET", { status: 502 })],
			["redirect", () => new Response(null, { status: 302 })],
			["broken body", () => brokenBody()],
			["invalid JSON", () => new Response("{")],
			["missing matched_files", () => jsonResponse({})],
			[
				"oversized response",
				() => new Response(" ".repeat(1024 * 1024 + 1)),
			],
		];
		it.each(laterPageFailures)(
			"handles a failed page: %s",
			async (_, response) => {
				fetchMock
					.mockResolvedValueOnce(response())
					.mockResolvedValueOnce(searchPage([], "c1"))
					.mockResolvedValueOnce(response())
					.mockResolvedValueOnce(searchPage([match("a.ts")], "c1"))
					.mockResolvedValueOnce(response());
				for (const res of [await search(), await search()]) {
					expect(res.results).toEqual([]);
					expect(res.error).toBeDefined();
					expect(res.error?.message).not.toContain("SECRET");
				}
				const partial = await search();
				expect(partial.error).toBeUndefined();
				expect(partial.results).toHaveLength(1);
				expect(partial.notice).toContain("may be missing");
				expect(fetchMock).toHaveBeenCalledTimes(5);
			},
		);

		it("keeps earlier results when a later page times out", async () => {
			const controller = new AbortController();
			const timeout = vi
				.spyOn(AbortSignal, "timeout")
				.mockReturnValueOnce(controller.signal);
			fetchMock
				.mockResolvedValueOnce(searchPage([match("a.ts")], "c1"))
				.mockResolvedValueOnce(brokenBody(() => controller.abort()));
			const res = await search();
			timeout.mockRestore();
			expect(res.results).toHaveLength(1);
			expect(res.notice).toContain("may be missing");
		});

		it.each([
			undefined,
			null,
			{},
			{ has_more: "false" },
			{ has_more: true },
			{ has_more: true, next_cursor: "" },
			{ has_more: true, next_cursor: 7 },
			{ has_more: "true", next_cursor: "c1" },
		])("treats pagination %j as incomplete", async (pagination) => {
			fetchMock
				.mockResolvedValueOnce(
					searchPage([match("a.ts")], undefined, { pagination }),
				)
				.mockResolvedValueOnce(
					searchPage([], undefined, { pagination }),
				);
			expect((await search()).notice).toContain("may be missing");
			const empty = await search();
			expect(empty.error?.message).toContain("stopped before");
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});

		it.each([undefined, "", 7])(
			"needs a request ID for the next page, not %j",
			async (id) => {
				fetchMock.mockResolvedValueOnce(
					searchPage([match("a.ts")], "c1", { id }),
				);
				expect((await search()).notice).toContain("may be missing");
				expect(fetchMock).toHaveBeenCalledTimes(1);
			},
		);

		it("stops when a cursor repeats", async () => {
			for (const cursor of ["A", "B", "A"]) {
				fetchMock.mockResolvedValueOnce(
					searchPage([match(`${cursor}.ts`)], cursor),
				);
			}
			const res = await search();
			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect(sentBody(2).request_id).toBe("request-B");
			expect(res.notice).toContain("may be missing");
		});

		it.each([true, false])(
			"stops after 5 pages (results: %s)",
			async (found) => {
				let count = 0;
				fetchMock.mockImplementation(async () => {
					count += 1;
					return searchPage(
						found ? [match(`${count}.ts`)] : [],
						`c${count}`,
					);
				});
				const res = await search();
				expect(fetchMock).toHaveBeenCalledTimes(5);
				expect(res.results).toHaveLength(found ? 5 : 0);
				expect(Boolean(res.error)).toBe(!found);
				expect(Boolean(res.notice?.includes("may be missing"))).toBe(
					found,
				);
			},
		);

		it("never treats a valid empty search as proof", async () => {
			fetchMock.mockResolvedValueOnce(searchPage([]));
			const res = await search();
			expect(res).toEqual({
				results: [],
				notice: expect.stringContaining("does not prove"),
			});
			expect(res.notice).toContain("default branch");
		});

		it.each([
			[400, {}, "request_failed", "HTTP 400"],
			[401, {}, "unauthorized", ""],
			[403, {}, "forbidden", "read:workspace:bitbucket"],
			[403, { "retry-after": "5" }, "rate_limited", "rate"],
			[404, {}, "request_failed", "code search isn't available"],
			[429, {}, "rate_limited", ""],
			[502, {}, "provider_error", ""],
		])("explains HTTP %i %j as %s", async (status, headers, kind, text) => {
			const log = vi.spyOn(console, "error").mockImplementation(() => {});
			fetchMock.mockResolvedValueOnce(
				new Response("SECRET", {
					status,
					headers: new Headers(headers as HeadersInit),
				}),
			);
			const { error } = await search();
			expect(error).toMatchObject({ kind, status });
			expect(error?.message).toContain(text);
			expect(error?.message).not.toContain("SECRET");
			expect(JSON.stringify(log.mock.calls)).not.toMatch(
				/SECRET|bb-token-secret|dev@example/,
			);
			log.mockRestore();
		});

		it("hides request exceptions", async () => {
			const log = vi.spyOn(console, "error").mockImplementation(() => {});
			fetchMock.mockRejectedValueOnce(new Error("bb-token-secret"));
			const { error } = await search();
			expect(error?.kind).toBe("request_failed");
			expect(JSON.stringify([error, log.mock.calls])).not.toContain(
				"bb-token-secret",
			);
			log.mockRestore();
		});
	});

	describe("code-search.ts facade dispatches BITBUCKET", () => {
		it("routes searchRepositoryCode, getRepositoryFile, and listRepositoryStructure to Bitbucket", async () => {
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({
						matched_files: [
							{
								path: "src/a.ts",
								version: COMMIT,
								url: `https://bitbucket.org/example-ws/example-repo/src/${COMMIT}/src/a.ts`,
								matched_chunks: [{ source_code: "foo()" }],
							},
						],
						pagination: { has_more: false },
					}),
				)
				.mockResolvedValueOnce(
					new Response("file body", {
						status: 200,
						headers: { "content-type": "text/plain" },
					}),
				)
				.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{ path: "src/a.ts", type: "commit_file", size: 9 },
						],
					}),
				);

			const searchRes = await searchRepositoryCode({
				...BASE_PARAMS,
				query: "foo",
			});
			expect(searchRes.error).toBeUndefined();
			expect(searchRes.results).toHaveLength(1);

			const fileRes = await getRepositoryFile({
				...BASE_PARAMS,
				branch: "main",
				path: "src/a.ts",
			});
			expect(fileRes.error).toBeUndefined();
			expect(fileRes.content).toBe("file body");

			const treeRes = await listRepositoryStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(treeRes.error).toBeUndefined();
			expect(treeRes.entries).toHaveLength(1);
		});
	});

	describe("repository boundary and redirect hardening", () => {
		const UNSAFE_LOCATION = {
			kind: "request_failed",
			message:
				"The path, branch or repository name is not allowed. Use a path relative to the repository root, without . or .. segments.",
		};
		const SOURCE_URL = `https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/src/${COMMIT}/`;
		// Parse the URL like fetch does, so a hidden ".." can't pass unnoticed.
		const sentUrl = (call: number) =>
			new URL(String(fetchMock.mock.calls[call]?.[0]));
		const redirectTo = (status: number) =>
			new Response(null, {
				status,
				headers: { location: "https://lfs.example.com/blob" },
			});

		it.each([
			"..",
			"./../README.md",
			"src/./a.ts",
			"src/../../other-repo/secret.txt",
			"src/\nindex.ts",
			"broken\ud800",
		])(
			"blocks %j before any request, even without a branch",
			async (path) => {
				for (const branch of ["main", undefined]) {
					const file = await getBitbucketFile({
						...BASE_PARAMS,
						branch,
						path,
					});
					const tree = await listBitbucketStructure({
						...BASE_PARAMS,
						branch,
						directory: path,
					});
					expect(file.error).toEqual(UNSAFE_LOCATION);
					expect(tree.error).toEqual(UNSAFE_LOCATION);
				}
				expect(fetchMock).not.toHaveBeenCalled();
				expect(branchMock).not.toHaveBeenCalled();
				expect(metaMock).not.toHaveBeenCalled();
			},
		);

		it.each([
			{ owner: "ws/other" },
			{ owner: ".." },
			{ repo: ".." },
			{ repo: "" },
			{ branch: ".." },
			{ branch: "feature/../main" },
			{ branch: "broken\ud800" },
		])("blocks %j before any request", async (overrides) => {
			const params = { ...BASE_PARAMS, ...overrides };
			const file = await getBitbucketFile({ ...params, path: "a.ts" });
			const tree = await listBitbucketStructure(params);
			expect(file.error).toEqual(UNSAFE_LOCATION);
			expect(tree.error).toEqual(UNSAFE_LOCATION);
			expect(fetchMock).not.toHaveBeenCalled();
			expect(branchMock).not.toHaveBeenCalled();
			expect(metaMock).not.toHaveBeenCalled();
		});

		it.each(["..", "a/../b", "main\nx", "a\u0000b", "broken\ud800"])(
			"stops after the lookup when the default branch is %j",
			async (name) => {
				fetchMock.mockImplementation(async () =>
					jsonResponse({ mainbranch: { name } }),
				);
				const file = await getBitbucketFile({
					...BASE_PARAMS,
					path: "a.ts",
				});
				expect(fetchMock).toHaveBeenCalledTimes(1);
				const tree = await listBitbucketStructure(BASE_PARAMS);
				expect(fetchMock).toHaveBeenCalledTimes(2);
				expect(file.error).toEqual(UNSAFE_LOCATION);
				expect(tree.error).toEqual(UNSAFE_LOCATION);
				expect(branchMock).not.toHaveBeenCalled();
				expect(metaMock).not.toHaveBeenCalled();
			},
		);

		it.each([
			".github/café notes/.../ci.yml",
			"docs/\u{1F600}.md",
			"%2e%2e/x",
			"%252e%252e/x",
			"..\\x",
			"a?format=meta",
			"a#b",
			"．．/x",
		])("keeps %j inside the repository", async (path) => {
			metaMock
				.mockResolvedValueOnce(
					jsonResponse({ type: "commit_file", attributes: [] }),
				)
				.mockResolvedValueOnce(
					jsonResponse({ type: "commit_directory" }),
				);
			fetchMock
				.mockResolvedValueOnce(new Response("ok"))
				.mockResolvedValueOnce(jsonResponse({ values: [] }));

			const file = await getBitbucketFile({
				...BASE_PARAMS,
				branch: "main",
				path,
			});
			const tree = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				directory: path,
			});

			expect(file.content).toBe("ok");
			expect(tree.error).toBeUndefined();
			for (const [call, search] of ["", `?${LIST_QUERY}`].entries()) {
				const url = sentUrl(call);
				expect(url.href.startsWith(SOURCE_URL)).toBe(true);
				expect(url.search).toBe(search);
				expect(url.hash).toBe("");
				expect(
					decodeURIComponent(url.pathname).endsWith(
						`/${COMMIT}/${path}`,
					),
				).toBe(true);
			}
		});

		it.each(["./README.md", ".//./README.md"])(
			"reads %j from the repository root",
			async (path) => {
				fetchMock.mockResolvedValueOnce(new Response("ok"));
				const file = await getBitbucketFile({
					...BASE_PARAMS,
					branch: "main",
					path,
				});
				expect(file).toMatchObject({ path, content: "ok" });
				expect(sentUrl(0).href).toBe(`${SOURCE_URL}README.md`);
			},
		);

		it("encodes an encoded-dot branch as one segment", async () => {
			fetchMock.mockResolvedValueOnce(new Response("ok"));
			await getBitbucketFile({
				...BASE_PARAMS,
				branch: "%2e%2e",
				path: "a.ts",
			});
			const lookup = new URL(String(branchMock.mock.calls[0]?.[0]));
			expect(lookup.pathname).toBe(
				"/2.0/repositories/example-ws/example-repo/refs/branches/%252e%252e",
			);
			expect(sentUrl(0).href).toBe(`${SOURCE_URL}a.ts`);
		});

		it.each([
			`${SOURCE_URL}other?page=2`,
			SOURCE_URL.replace("example-repo", "other-repo").concat(
				"src?page=2",
			),
			SOURCE_URL.replace(COMMIT, "b".repeat(40)).concat("src?page=2"),
			"https://api.bitbucket.org/2.0/user/emails?page=2",
			`${SOURCE_URL}src?page=2`.replace("https://", "https://u:p@"),
			`${SOURCE_URL}src?page=2`.replace(".org/", ".org:8443/"),
			`${SOURCE_URL}src?page=2`.replace("https:", "http:"),
			`${SOURCE_URL}src?pagelen=100`,
			`${SOURCE_URL}%ZZ?page=2`,
			"not a url",
		])("does not follow next link %s", async (next) => {
			metaMock.mockResolvedValueOnce(
				jsonResponse({ type: "commit_directory" }),
			);
			fetchMock.mockResolvedValueOnce(
				jsonResponse({
					values: [
						{ path: "src/a.ts", type: "commit_file", size: 1 },
					],
					next,
				}),
			);
			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				directory: "src",
			});
			expect(res.truncated).toBe(true);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it("takes only the page token from next and stops when it repeats", async () => {
			metaMock.mockResolvedValueOnce(
				jsonResponse({ type: "commit_directory" }),
			);
			fetchMock.mockImplementation(async () =>
				jsonResponse({
					values: [
						{
							path: "app/(auth)/login.ts",
							type: "commit_file",
							size: 1,
						},
					],
					next: `${SOURCE_URL}app/%28auth%29/?max_depth=50&format=meta&q=x&page=E8Ux#f`,
				}),
			);
			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
				directory: "app/(auth)",
			});
			expect(res.truncated).toBe(true);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(sentUrl(1).href).toBe(
				`${SOURCE_URL}app/(auth)?${LIST_QUERY}&page=E8Ux`,
			);
		});

		it("stops when an earlier page comes back (A, B, A)", async () => {
			for (const page of ["A", "B", "A"]) {
				fetchMock.mockResolvedValueOnce(
					jsonResponse({
						values: [
							{
								path: `file-${page}.ts`,
								type: "commit_file",
								size: 1,
							},
						],
						next: `${SOURCE_URL}?page=${page}`,
					}),
				);
			}
			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "main",
			});
			expect(res.error).toBeUndefined();
			expect(res.truncated).toBe(true);
			expect(fetchMock).toHaveBeenCalledTimes(3);
		});

		it.each([301, 302, 307])(
			"does not follow HTTP %i on any request",
			async (status) => {
				const redirected = { kind: "request_failed", status };
				const listing = { ...BASE_PARAMS, branch: "main" };

				fetchMock.mockResolvedValueOnce(redirectTo(status));
				const lookup = await getBitbucketFile({
					...BASE_PARAMS,
					path: "a.ts",
				});
				fetchMock.mockResolvedValueOnce(redirectTo(status));
				const file = await getBitbucketFile({
					...listing,
					path: "model.bin",
				});
				fetchMock.mockResolvedValueOnce(redirectTo(status));
				const firstPage = await listBitbucketStructure(listing);
				fetchMock
					.mockResolvedValueOnce(
						jsonResponse({
							values: [],
							next: `${SOURCE_URL}?page=2`,
						}),
					)
					.mockResolvedValueOnce(redirectTo(status));
				const secondPage = await listBitbucketStructure(listing);

				for (const result of [lookup, file, firstPage, secondPage]) {
					expect(result.error).toMatchObject(redirected);
				}
				expect(file.error?.message).toContain("Git LFS");
				branchMock.mockResolvedValueOnce(redirectTo(status));
				const branchLookup = await listBitbucketStructure(listing);
				expect(branchLookup.error).toMatchObject(redirected);
				for (const result of [
					lookup,
					firstPage,
					secondPage,
					branchLookup,
				]) {
					expect(result.error?.message).not.toContain("Git LFS");
				}
				expect(fetchMock).toHaveBeenCalledTimes(5);
				for (const [, init] of [
					...fetchMock.mock.calls,
					...branchMock.mock.calls,
					...metaMock.mock.calls,
				]) {
					expect(init.redirect).toBe("manual");
				}
			},
		);
	});

	describe("commit lookup", () => {
		const readBoth = async (branch?: string) => [
			await getBitbucketFile({ ...BASE_PARAMS, branch, path: "a.ts" }),
			await listBitbucketStructure({ ...BASE_PARAMS, branch }),
		];

		it.each([
			[401, "unauthorized"],
			[403, "forbidden"],
			[404, "request_failed"],
			[429, "rate_limited"],
			[503, "provider_error"],
		] as const)(
			"reports HTTP %i as %s, never as a missing file",
			async (status, kind) => {
				const failed = async () =>
					new Response("SECRET_PROVIDER_BODY", { status });
				branchMock.mockImplementation(failed);
				const branchResults = await readBoth("feature/login");
				expect(branchMock).toHaveBeenCalledTimes(2);
				expect(fetchMock).not.toHaveBeenCalled();

				fetchMock.mockImplementation(failed);
				const defaultResults = await readBoth();
				expect(branchMock).toHaveBeenCalledTimes(2);
				expect(fetchMock).toHaveBeenCalledTimes(2);

				for (const { error } of [...branchResults, ...defaultResults]) {
					expect(error).toMatchObject({ kind, status });
					expect(error?.message).not.toContain("SECRET");
				}
			},
		);

		it.each([
			null,
			{},
			{ target: null },
			{ target: { hash: "main" } },
			{ target: { hash: "../../other-repo" } },
			{ target: { hash: "a".repeat(39) } },
			{ target: { hash: `${"a".repeat(40)}/x` } },
			{ target: { hash: ["a".repeat(40)] } },
		])("reads nothing when the commit response is %j", async (body) => {
			branchMock.mockImplementation(async () => jsonResponse(body));
			for (const { error } of await readBoth("main")) {
				expect(error?.kind).toBe("request_failed");
				expect(error?.message).toContain("valid commit");
			}
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it.each([
			null,
			{},
			{ mainbranch: null },
			{ mainbranch: { name: " " } },
			{ mainbranch: { name: 7 } },
		])(
			"does not guess a branch when the repository is %j",
			async (body) => {
				fetchMock.mockImplementation(async () => jsonResponse(body));
				for (const { error } of await readBoth()) {
					expect(error?.kind).toBe("request_failed");
					expect(error?.message).toContain("default branch");
				}
				expect(fetchMock).toHaveBeenCalledTimes(2);
				expect(branchMock).not.toHaveBeenCalled();
				expect(metaMock).not.toHaveBeenCalled();
			},
		);

		it("reports a lookup that throws", async () => {
			branchMock.mockRejectedValue(new Error("bb-token-secret"));
			for (const { error } of await readBoth("main")) {
				expect(error?.kind).toBe("request_failed");
				expect(error?.message).not.toContain("bb-token-secret");
			}
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("looks up the commit once and uses it for every page", async () => {
			const listing = `https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/src/${COMMIT}/`;
			fetchMock
				.mockResolvedValueOnce(
					jsonResponse({ values: [], next: `${listing}?page=2` }),
				)
				.mockResolvedValueOnce(jsonResponse({ values: [] }));
			const res = await listBitbucketStructure({
				...BASE_PARAMS,
				branch: "feature/login",
			});
			expect(res).toMatchObject({ truncated: false });
			expect(res.error).toBeUndefined();
			expect(branchMock).toHaveBeenCalledTimes(1);
			expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
				`${listing}?${LIST_QUERY}`,
				`${listing}?${LIST_QUERY}&page=2`,
			]);
		});
	});
});
