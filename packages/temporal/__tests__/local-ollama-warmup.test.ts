import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startLocalOllamaWarmup } from "../src/lib/local-ollama-warmup";

const env = {
	NODE_ENV: "development",
	FABRIC_LOCAL_OLLAMA_WARM_CHAT: "example-chat:1b",
	FABRIC_LOCAL_OLLAMA_WARM_EMBEDDINGS: "example-embed:2b",
} as const;

const post = vi.fn<typeof fetch>();
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("fetch", post.mockResolvedValue(new Response(null)));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	post.mockReset();
});

it.each([
	{ NODE_ENV: "development" },
	{ ...env, NODE_ENV: "production" },
	{ ...env, NODE_ENV: "test" },
	{ ...env, FABRIC_LOCAL_OLLAMA_WARM_PORT: "11434@example.com" },
	{ ...env, FABRIC_LOCAL_OLLAMA_WARM_PORT: "65536" },
	{
		...env,
		FABRIC_LOCAL_OLLAMA_WARM_CHAT: "foo:cloud",
		FABRIC_LOCAL_OLLAMA_WARM_EMBEDDINGS: "http://example.com",
	},
] as const)(
	"does nothing without valid local development opt-in %#",
	(config) => {
		startLocalOllamaWarmup(config);
		expect(post).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("warms both models with empty requests, renews and stops", async () => {
	const stop = startLocalOllamaWarmup({
		...env,
		FABRIC_LOCAL_OLLAMA_WARM_PORT: "12345",
	});
	await vi.advanceTimersByTimeAsync(0);
	expect(post).toHaveBeenCalledTimes(2);
	for (const [url, options] of post.mock.calls) {
		expect(options).toMatchObject({
			method: "POST",
			redirect: "error",
			headers: { "Content-Type": "application/json" },
		});
		expect(options?.headers).toEqual({
			"Content-Type": "application/json",
		});
		const body = JSON.parse(String(options?.body));
		if (url === "http://127.0.0.1:12345/api/embed") {
			expect(body).toEqual({
				model: "example-embed:2b",
				input: [],
				keep_alive: "6m",
			});
		} else {
			expect(url).toBe("http://127.0.0.1:12345/api/generate");
			expect(body).toEqual({
				model: "example-chat:1b",
				stream: false,
				keep_alive: "6m",
			});
		}
	}
	await vi.advanceTimersByTimeAsync(240000);
	expect(post).toHaveBeenCalledTimes(4);
	stop?.();
	await vi.advanceTimersByTimeAsync(240000);
	expect(post).toHaveBeenCalledTimes(4);
});

it("does not overlap slow cycles and cancels on shutdown", async () => {
	post.mockImplementation(() => new Promise(() => {}));
	const stop = startLocalOllamaWarmup(env);
	await vi.advanceTimersByTimeAsync(480000);
	expect(post).toHaveBeenCalledTimes(2);
	stop?.();
	for (const [, opts] of post.mock.calls) {
		expect(opts?.signal?.aborted).toBe(true);
	}
});

it("recovers from connection and HTTP failures without exposing error details", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	post.mockRejectedValueOnce(
		new Error("private error"),
	).mockResolvedValueOnce(new Response("private body", { status: 503 }));
	const stop = startLocalOllamaWarmup(env);
	await vi.advanceTimersByTimeAsync(240000);
	expect(post).toHaveBeenCalledTimes(4);
	expect(warn).toHaveBeenCalled();
	expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
	stop?.();
});

it.each([
	[" ", "11434"],
	[" 12345 ", "12345"],
])("handles whitespace in local configuration (%s)", (port, expected) => {
	const stop = startLocalOllamaWarmup({
		NODE_ENV: "development",
		FABRIC_LOCAL_OLLAMA_WARM_CHAT: " example-chat:1b ",
		FABRIC_LOCAL_OLLAMA_WARM_PORT: port,
	});
	expect(post).toHaveBeenCalledTimes(1);
	expect(post.mock.calls[0][0]).toBe(
		`http://127.0.0.1:${expected}/api/generate`,
	);
	expect(JSON.parse(String(post.mock.calls[0][1]?.body)).model).toBe(
		"example-chat:1b",
	);
	stop?.();
});

const extra = {
	NODE_ENV: "development",
	FABRIC_LOCAL_OLLAMA_WARM_CHATS: "11435=example-large:27b",
} as const;
const base = "http://127.0.0.1:11435/api";
function resident(...models: string[]) {
	return Response.json({ models: models.map((model) => ({ model })) });
}

it("warms a second loopback server alongside the chat and embedding worker", async () => {
	post.mockImplementation(async (url) =>
		String(url).endsWith("/ps") ? resident() : new Response(null),
	);
	const stop = startLocalOllamaWarmup({ ...env, ...extra });
	await vi.advanceTimersByTimeAsync(0);
	expect(post).toHaveBeenCalledTimes(4);
	expect(post).toHaveBeenCalledWith(
		`${base}/ps`,
		expect.objectContaining({ redirect: "error" }),
	);
	expect(post).toHaveBeenCalledWith(
		`${base}/generate`,
		expect.objectContaining({
			method: "POST",
			redirect: "error",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model: "example-large:27b",
				stream: false,
				keep_alive: "6m",
			}),
		}),
	);
	await vi.advanceTimersByTimeAsync(240000);
	expect(post).toHaveBeenCalledTimes(8);
	stop?.();
	await vi.advanceTimersByTimeAsync(480000);
	expect(post).toHaveBeenCalledTimes(8);
});

it("leaves another model alone, then loads and renews after the server is free", async () => {
	post.mockResolvedValueOnce(resident("other:latest"))
		.mockResolvedValueOnce(resident())
		.mockResolvedValueOnce(new Response(null))
		.mockResolvedValueOnce(resident("example-large:27b"));
	const stop = startLocalOllamaWarmup(extra);
	await vi.advanceTimersByTimeAsync(0);
	expect(post).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(60000);
	expect(post.mock.calls.map(([url]) => url)).toEqual([
		`${base}/ps`,
		`${base}/ps`,
		`${base}/generate`,
	]);
	await vi.advanceTimersByTimeAsync(240000);
	expect(post.mock.calls.at(-1)?.[0]).toBe(`${base}/generate`);
	expect(post).toHaveBeenCalledTimes(5);
	stop?.();
});

it("keeps other servers on schedule during a stalled probe and aborts on shutdown", async () => {
	let release!: (r: Response) => void;
	post.mockImplementation(async (url) =>
		String(url) === `${base}/ps`
			? new Promise((resolve) => {
					release = resolve;
				})
			: new Response(null),
	);
	const stop = startLocalOllamaWarmup({ ...env, ...extra });
	await vi.advanceTimersByTimeAsync(240000);
	expect(post).toHaveBeenCalledTimes(5);
	stop?.();
	expect(
		post.mock.calls.find(([url]) => url === `${base}/ps`)?.[1]?.signal
			?.aborted,
	).toBe(true);
	release(resident());
	await vi.advanceTimersByTimeAsync(240000);
	expect(post).toHaveBeenCalledTimes(5);
});

it("fails closed on an unavailable or malformed model list and recovers", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	post.mockResolvedValueOnce(new Response("private", { status: 503 }))
		.mockResolvedValueOnce(Response.json({}))
		.mockResolvedValueOnce(resident());
	const stop = startLocalOllamaWarmup(extra);
	await vi.advanceTimersByTimeAsync(120000);
	expect(post.mock.calls.map(([url]) => url)).toEqual([
		`${base}/ps`,
		`${base}/ps`,
		`${base}/ps`,
		`${base}/generate`,
	]);
	expect(warn).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
	stop?.();
});

it.each([
	{ ...extra, NODE_ENV: "production" },
	{ ...extra, NODE_ENV: "test" },
	{
		...extra,
		FABRIC_LOCAL_OLLAMA_WARM_CHATS:
			"11435@host=example,0=chat,65536=chat,11435=example:cloud,11436=https://example.com",
	},
] as const)("ignores invalid or non-development extra targets %#", (config) => {
	expect(startLocalOllamaWarmup(config)).toBeUndefined();
	expect(post).not.toHaveBeenCalled();
});

it("bounds the list and never warms competing chat models on the same port", async () => {
	post.mockImplementation(async () => resident("other:latest"));
	const stop = startLocalOllamaWarmup({
		...env,
		FABRIC_LOCAL_OLLAMA_WARM_CHATS:
			"11434=other, 11435 = example ,11435=second," +
			Array.from({ length: 10 }, (_, i) => `${12000 + i}=example`).join(
				",",
			),
	});
	await vi.advanceTimersByTimeAsync(0);
	expect(
		post.mock.calls
			.filter(([url]) => String(url).endsWith("/ps"))
			.map(([url]) => url),
	).toEqual([
		`${base}/ps`,
		...Array.from(
			{ length: 7 },
			(_, i) => `http://127.0.0.1:${12000 + i}/api/ps`,
		),
	]);
	stop?.();
});

it("respects a longer existing lease, including implicit latest tags", async () => {
	post.mockResolvedValueOnce(
		Response.json({
			models: [
				{
					name: "example:latest",
					expires_at: new Date(Date.now() + 15 * 60000).toISOString(),
				},
			],
		}),
	).mockResolvedValueOnce(
		Response.json({
			models: [
				{
					model: "example:latest",
					expires_at: new Date(Date.now() + 120000).toISOString(),
				},
			],
		}),
	);
	const stop = startLocalOllamaWarmup({
		...extra,
		FABRIC_LOCAL_OLLAMA_WARM_CHATS: "11435=example",
	});
	await vi.advanceTimersByTimeAsync(0);
	expect(post).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(60000);
	expect(post.mock.calls.map(([url]) => url)).toEqual([
		`${base}/ps`,
		`${base}/ps`,
		`${base}/generate`,
	]);
	stop?.();
});
