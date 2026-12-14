// @vitest-environment node
// See docs/features/fabric-agents-execution-acceptance.md for fixture boundaries.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { assert, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	signal: vi.fn(),
	find: vi.fn(),
	config: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getLoopNotifyConfiguration: m.config,
	db: { codingRun: { findFirst: m.find } },
}));
vi.mock("@repo/utils", () => ({ decryptApiKey: (s: string) => s }));
vi.mock("@repo/api/lib/rate-limit", () => ({
	checkRateLimit: async () => ({ allowed: true }),
	RATE_LIMIT_PRESETS: { webhook: { limit: 60, windowMs: 60000 } },
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({
		workflow: {
			getHandle: (id: string) => ({
				signal: (name: string) => m.signal(id, name),
			}),
		},
	}),
}));
vi.mock("@repo/temporal/coding-execution-rollout", () => ({
	isFabricLoopProviderEnabled: () => true,
}));

import { parseLoopSignature, signatureMatches } from "../../lib";
import { POST } from "../route";

const root = process.env.FABRIC_AGENTS_ACCEPTANCE_SOURCE_ROOT;
const runtime = process.env.FABRIC_AGENTS_TEST_RUNTIME
	? resolve(process.env.FABRIC_AGENTS_TEST_RUNTIME)
	: undefined;
async function boot(source: string, home: string, children: Set<ChildProcess>) {
	const child = spawn(
		runtime ? join(runtime, "vendor/bun/bun") : "bun",
		[resolve(source, "scripts/remote-machine/loop-joint.fixture.ts")],
		{
			cwd: home,
			env: {
				HOME: home,
				PATH: process.env.PATH,
				NODE_ENV: "test",
				FABRIC_CONFIG_DIR: join(home, "profile"),
				FABRIC_AGENTS_TEST_RUNTIME: runtime,
			},
			stdio: ["pipe", "pipe", "inherit"],
		},
	);
	children.add(child);
	const exited = once(child, "exit");
	// On early exit the input pipe can close before the response. Report
	// the peer's exit from read/close instead of an unhandled stream error.
	child.stdin.on("error", () => child.kill("SIGKILL"));
	const timeout = setTimeout(() => child.kill("SIGKILL"), 25000);
	timeout.unref();
	child.once("close", () => {
		clearTimeout(timeout);
		children.delete(child);
	});
	const lines = createInterface({ input: child.stdout })[
		Symbol.asyncIterator
	]();
	async function read() {
		const line = await lines.next();
		if (line.done) {
			throw new Error("Loop test runner exited unexpectedly");
		}
		return JSON.parse(line.value);
	}
	let port: number;
	try {
		const hello = await Promise.race([
			read(),
			exited.then(() => {
				throw new Error("Failed to start Loop peer");
			}),
		]);
		port = hello.port;
		if (!Number.isInteger(port) || port < 1 || port > 65535) {
			throw new Error("Invalid Loop peer port");
		}
	} catch (error) {
		child.kill("SIGKILL");
		await exited.catch(() => undefined);
		throw error;
	}
	return {
		origin: `http://127.0.0.1:${port}`,
		async command(op: string, options: Record<string, unknown> = {}) {
			child.stdin.write(`${JSON.stringify({ op, ...options })}\n`);
			return read();
		},
		async close(crash = false) {
			if (child.exitCode !== null || child.signalCode !== null) {
				return;
			}
			if (crash) {
				child.kill("SIGKILL");
			} else {
				child.stdin.end('{"op":"stop"}\n');
			}
			const [code, signal] = await exited;
			if (crash ? signal !== "SIGKILL" : code !== 0) {
				throw new Error("Loop peer did not stop as expected");
			}
		},
	};
}
it.skipIf(!root)(
	"recovers a lost submit and separates signed events on a shared Loop runner",
	async ({ onTestFinished }) => {
		if (!root) {
			throw new Error("Missing Agents checkout");
		}
		const { LoopClient } = await import("@repo/temporal/coding-execution");
		const home = await mkdtemp(join(tmpdir(), "loop-joint-"));
		const children = new Set<ChildProcess>();
		const trackerSecret = randomBytes(32).toString("hex");
		const secret = randomBytes(32).toString("hex");
		const external = {
			system: "fabric" as const,
			runId: "run-1",
			projectId: "example-project",
			storyId: "story-1",
		};
		const task = {
			title: "Export invoices",
			description: "Omit internal notes.",
			repo: "example-org/app",
			criteria: ["Only external fields"],
			gates: ["plan"],
			external,
			contextSnapshot: {
				version: 1 as const,
				projectId: external.projectId,
				storyId: external.storyId,
				sources: [
					{
						kind: "stack" as const,
						ref: "stack",
						text: "TypeScript",
					},
				],
			},
		};
		let portalId = "";
		m.config.mockResolvedValue({
			connectionId: "portal",
			organizationId: "example-org",
			projectId: external.projectId,
			encryptedNotifySecret: secret,
		});
		m.find.mockImplementation(({ where }) =>
			where.providerSessionId === portalId &&
			where.id === external.runId &&
			where.projectId === external.projectId
				? {
						id: external.runId,
						workflowId: "workflow-1",
						storyId: external.storyId,
						providerMetadata: {
							executionTarget: { connectionId: "portal" },
						},
					}
				: null,
		);
		let drop = true;
		const received: string[] = [];
		const statuses: number[] = [];
		const trackerStatuses: number[] = [];
		const failures: unknown[] = [];
		const notify = (body: string, signature: string) =>
			POST(
				new Request("https://example.org/api/loop/events/portal", {
					method: "POST",
					body,
					headers: { "x-fabric-loop-signature": signature },
				}),
				{ params: Promise.resolve({ connectionId: "portal" }) },
			);
		const server = createServer(async (req, res) => {
			try {
				const chunks: Buffer[] = [];
				for await (const chunk of req) {
					chunks.push(chunk);
				}
				const body = Buffer.concat(chunks).toString();
				const signature = parseLoopSignature(
					String(req.headers["x-fabric-loop-signature"]),
					Date.now(),
				);
				const key = req.url === "/portal" ? secret : trackerSecret;
				if (!signature || !signatureMatches(signature, body, key)) {
					res.writeHead(401).end();
					return;
				}
				received.push(`${req.url}:${JSON.parse(body).item.id}`);
				if (req.url === "/portal" && !drop) {
					const result = await notify(
						body,
						String(req.headers["x-fabric-loop-signature"]),
					);
					statuses.push(result.status);
					res.writeHead(result.status).end();
				} else {
					if (req.url === "/tracker") {
						// Replay to the wrong receiver. The tracker's valid signature
						// must not authenticate it on the portal connection.
						const wrong = await notify(
							body,
							String(req.headers["x-fabric-loop-signature"]),
						);
						trackerStatuses.push(wrong.status);
					}
					res.writeHead(204).end();
				}
			} catch (error) {
				failures.push(error);
				res.writeHead(500).end();
			}
		});
		onTestFinished(async () => {
			await Promise.all(
				Array.from(children, async (child) => {
					const closed = new Promise<void>((done) =>
						child.once("close", () => done()),
					);
					child.kill("SIGKILL");
					await closed;
				}),
			);
			if (server.listening) {
				const closed = once(server, "close");
				server.close();
				server.closeAllConnections();
				await closed;
			}
			await rm(home, { recursive: true, force: true });
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		if (!address || typeof address === "string") {
			throw new Error("Missing loopback receiver");
		}
		let runner = await boot(root, home, children);
		try {
			const portal = await runner.command("pair", {
				client: "portal",
				port: address.port,
				secret,
			});
			const tracker = await runner.command("pair", {
				client: "tracker",
				port: address.port,
				secret: trackerSecret,
			});
			const client = () =>
				new LoopClient(runner.origin, portal.token, fetch);
			const deliver = async () => {
				const result = await runner.command("deliver");
				if (failures.length) {
					throw failures[0];
				}
				return result.pending;
			};
			let firstStatus = 0;
			const lost = new LoopClient(
				runner.origin,
				portal.token,
				async (url, init) => {
					const response = await fetch(url, init);
					firstStatus = response.status;
					portalId = (await response.json()).id;
					throw new Error("Simulated loss after commit");
				},
			);
			await expect(lost.submit(task, external.runId)).rejects.toThrow();
			expect(firstStatus).toBe(201);
			expect(portalId).toBeTruthy();
			await runner.close(true);
			runner = await boot(root, home, children);
			let replayStatus = 0;
			const resumed = new LoopClient(
				runner.origin,
				portal.token,
				async (url, init) => {
					const response = await fetch(url, init);
					replayStatus = response.status;
					return response;
				},
			);
			expect((await resumed.submit(task, external.runId)).id).toBe(
				portalId,
			);
			expect(replayStatus).toBe(200);
			expect(await runner.command("count")).toEqual({ count: 1 });
			expect(await runner.command("plan")).toEqual({ id: portalId });
			expect(await deliver()).toBe(0);
			expect(received).toEqual([`/portal:${portalId}`]);
			expect(m.signal).not.toHaveBeenCalled();
			// The callback was acknowledged but lost. A poll still discovers the gate.
			const first = (await client().read(portalId)).checkpoint;
			assert(first);
			expect(first.stage).toBe("plan");
			expect(await runner.command("claim")).toEqual({ id: null });
			drop = false;
			const other = await fetch(
				`${runner.origin}/api/fabric/v1/loop/items`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${tracker.token}`,
						"Content-Type": "application/json",
						"Idempotency-Key": external.runId,
					},
					body: JSON.stringify({
						...task,
						external: { ...external, system: "example.tracker" },
					}),
				},
			);
			expect(other.status).toBe(201);
			const trackerId = (await other.json()).id;
			expect(trackerId).not.toBe(portalId);
			expect(await runner.command("plan")).toEqual({ id: trackerId });
			expect(await deliver()).toBe(0);
			expect(received).toEqual([
				`/portal:${portalId}`,
				`/tracker:${trackerId}`,
			]);
			expect(m.signal).not.toHaveBeenCalled();
			expect(trackerStatuses).toEqual([401]);
			const otherClient = new LoopClient(
				runner.origin,
				tracker.token,
				fetch,
			);
			expect(
				(await otherClient.decide(portalId, first.id, "approve"))
					.outcome,
			).toBe("refused");
			expect(
				(
					await client().decide(
						portalId,
						first.id,
						"revise",
						"Clarify fields",
					)
				).outcome,
			).toBe("sent");
			expect(await runner.command("plan")).toEqual({ id: portalId });
			expect(await deliver()).toBe(0);
			expect(received).toEqual([
				`/portal:${portalId}`,
				`/tracker:${trackerId}`,
				`/portal:${portalId}`,
			]);
			expect(statuses).toEqual([202]);
			expect(m.signal).toHaveBeenCalledExactlyOnceWith(
				"workflow-1",
				"loopNudge",
			);
			const next = (await client().read(portalId)).checkpoint;
			assert(next);
			expect(next.id).not.toBe(first.id);
			expect(
				(await client().decide(portalId, first.id, "approve")).outcome,
			).toBe("stale");
			const approved = await client().decide(
				portalId,
				next.id,
				"approve",
			);
			assert(approved.outcome === "sent");
			expect(approved.item.checkpoint).toBeNull();
			const replay = await client().decide(portalId, next.id, "approve");
			assert(replay.outcome === "sent");
			expect(replay.item.revision).toBe(approved.item.revision);
			expect(await runner.command("claim")).toEqual({ id: portalId });
			expect((await client().cancel(portalId)).outcome).toBe("cancelled");
			expect(await runner.command("late-result")).toEqual({
				stale: true,
			});
			expect((await client().read(portalId)).state).toBe("cancelled");
			// Either decision may arrive first. Cancellation must prevail and fence the builder.
			const held = (await otherClient.read(trackerId)).checkpoint;
			assert(held);
			expect(held.stage).toBe("plan");
			const [approval, cancel] = await Promise.all([
				otherClient.decide(trackerId, held.id, "approve"),
				otherClient.cancel(trackerId),
			]);
			expect(["sent", "stale"]).toContain(approval.outcome);
			expect(cancel.outcome).toBe("cancelled");
			expect((await otherClient.read(trackerId)).state).toBe("cancelled");
			expect(await runner.command("claim")).toEqual({ id: null });
			expect(await runner.command("count")).toEqual({ count: 2 });
			// Simulate an unavailable workflow on the final cancellation. A
			// failed callback remains outstanding even while waiting for retry.
			m.signal.mockRejectedValueOnce(new Error("Workflow unavailable"));
			expect(await deliver()).toBeGreaterThan(0);
			expect(statuses).toEqual([202, 503]);
			const beforeRetry = received.length;
			// A second tick must neither spin nor lose the failed cancellation.
			expect(await deliver()).toBeGreaterThan(0);
			expect(received).toHaveLength(beforeRetry);
			// Wait through the real first backoff, then require a successful
			// delivery to the original receiver and an empty outbox.
			await new Promise((resolve) => setTimeout(resolve, 5100));
			expect(await deliver()).toBe(0);
			expect(received.slice(beforeRetry)).toEqual([
				`/portal:${portalId}`,
			]);
			expect(statuses).toEqual([202, 503, 202]);
			expect(m.signal).toHaveBeenLastCalledWith(
				"workflow-1",
				"loopNudge",
			);
		} finally {
			await runner.close();
		}
	},
	30000,
);
