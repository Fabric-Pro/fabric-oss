import { createHmac } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	config: vi.fn(),
	findRun: vi.fn(),
	rateLimit: vi.fn(),
	signal: vi.fn(),
	getHandle: vi.fn(),
	enabled: true,
}));

vi.mock("@repo/database", () => ({
	getLoopNotifyConfiguration: m.config,
	db: { codingRun: { findFirst: m.findRun } },
}));
vi.mock("@repo/utils", () => ({
	decryptApiKey: (value: string) => {
		if (!value.startsWith("enc:")) {
			throw new Error("bad ciphertext");
		}
		return value.replace("enc:", "");
	},
}));
vi.mock("@repo/api/lib/rate-limit", () => ({
	checkRateLimit: m.rateLimit,
	RATE_LIMIT_PRESETS: { webhook: { limit: 60, windowMs: 60_000 } },
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({ workflow: { getHandle: m.getHandle } }),
}));
vi.mock("@repo/temporal/coding-execution-rollout", () => ({
	isFabricLoopProviderEnabled: () => m.enabled,
}));

import { POST } from "../route";

const SECRET = "example-notify-secret";
const event = {
	type: "loop.item.changed",
	id: "item-1:3",
	at: new Date().toISOString(),
	item: {
		id: "item-1",
		state: "planned",
		revision: 3,
		checkpoint: { id: "cp-1", stage: "plan" },
		external: {
			system: "fabric",
			storyId: "story-1",
			runId: "run-1",
			projectId: "example-project",
		},
	},
};

function sign(
	body: string,
	seconds = Math.floor(Date.now() / 1000),
	secret = SECRET,
) {
	return `t=${seconds},v1=${createHmac("sha256", secret).update(`${seconds}.${body}`).digest("hex")}`;
}

function post(body: string, signature: string | null) {
	return POST(
		new Request("https://app.example.com/api/loop/events/example-loop", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(signature ? { "x-fabric-loop-signature": signature } : {}),
			},
			body,
		}),
		{ params: Promise.resolve({ connectionId: "example-loop" }) },
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	m.enabled = true;
	m.rateLimit.mockResolvedValue({ allowed: true });
	m.config.mockResolvedValue({
		connectionId: "example-loop",
		projectId: "example-project",
		organizationId: "example-org",
		encryptedNotifySecret: `enc:${SECRET}`,
	});
	m.findRun.mockResolvedValue({
		id: "run-1",
		storyId: "story-1",
		workflowId: "coding-run-run-1",
		providerMetadata: {
			executionTarget: { connectionId: "example-loop" },
		},
	});
	m.getHandle.mockReturnValue({ signal: m.signal });
	m.signal.mockResolvedValue(undefined);
});

it("wakes the run's workflow for a signed, recent message", async () => {
	const body = JSON.stringify(event);
	const response = await post(body, sign(body));
	expect(response.status).toBe(202);
	expect(m.findRun).toHaveBeenCalledWith(
		expect.objectContaining({
			where: expect.objectContaining({
				id: "run-1",
				organizationId: "example-org",
				projectId: "example-project",
				provider: "LOOP",
				providerSessionId: "item-1",
				status: {
					in: [
						"QUEUED",
						"STARTING",
						"RUNNING",
						"AWAITING_APPROVAL",
						"AWAITING_REVIEW",
						"PR_OPENED",
					],
				},
			}),
		}),
	);
	expect(m.getHandle).toHaveBeenCalledWith("coding-run-run-1");
	expect(m.signal).toHaveBeenCalledWith("loopNudge");
});

it.each([
	["no signature", (_body: string) => null],
	["another secret", (body: string) => sign(body, undefined, "other-secret")],
	[
		"an old message",
		(body: string) => sign(body, Math.floor(Date.now() / 1000) - 600),
	],
	[
		"a message from the future",
		(body: string) => sign(body, Math.floor(Date.now() / 1000) + 600),
	],
	["a malformed signature", () => "t=1,v1=zz"],
	[
		"a v1 of the wrong length",
		(body: string) => `${sign(body).slice(0, -2)}`,
	],
	["a malformed t", (body: string) => sign(body).replace(/^t=\d+/, "t=abc")],
])(
	"refuses %s with the same 401, reading nothing",
	async (_name, signature) => {
		const body = JSON.stringify(event);
		const response = await post(body, signature(body));
		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ accepted: false });
		expect(m.findRun).not.toHaveBeenCalled();
		expect(m.signal).not.toHaveBeenCalled();
	},
);

it.each([
	["no signature", () => null],
	["a malformed signature", () => "t=1,v1=zz"],
	[
		"an old message",
		(body: string) => sign(body, Math.floor(Date.now() / 1000) - 600),
	],
])("refuses %s before looking up the connection", async (_name, signature) => {
	const body = JSON.stringify(event);
	expect((await post(body, signature(body))).status).toBe(401);
	expect(m.config).not.toHaveBeenCalled();
});

it("wakes a run whose workflow id wasn't saved, by its derived id", async () => {
	m.findRun.mockResolvedValue({
		id: "run-1",
		storyId: "story-1",
		workflowId: null,
		providerMetadata: {
			executionTarget: { connectionId: "example-loop" },
		},
	});
	const body = JSON.stringify(event);
	expect((await post(body, sign(body))).status).toBe(202);
	expect(m.getHandle).toHaveBeenCalledWith("coding-run-run-1");
});

it.each([
	["an unknown, inactive or bridge connection", null],
	[
		"a secret that can't be decrypted",
		{
			connectionId: "example-loop",
			projectId: "example-project",
			organizationId: "example-org",
			encryptedNotifySecret: "garbage",
		},
	],
])("answers %s with the same 401", async (_name, config) => {
	m.config.mockResolvedValue(config);
	const body = JSON.stringify(event);
	const response = await post(body, sign(body));
	expect(response.status).toBe(401);
	expect(await response.json()).toEqual({ accepted: false });
	expect(m.findRun).not.toHaveBeenCalled();
});

it("answers 404 while the Loop is off, before anything else", async () => {
	m.enabled = false;
	const body = JSON.stringify(event);
	expect((await post(body, sign(body))).status).toBe(404);
	expect(m.rateLimit).not.toHaveBeenCalled();
	expect(m.config).not.toHaveBeenCalled();
});

it.each([
	["another run", { ...event.item.external, runId: "run-2" }],
	["another story", { ...event.item.external, storyId: "story-2" }],
])("wakes nothing for a message naming %s", async (_name, external) => {
	const body = JSON.stringify({
		...event,
		item: { ...event.item, external },
	});
	expect((await post(body, sign(body))).status).toBe(202);
	expect(m.signal).not.toHaveBeenCalled();
});

it.each([
	["another tracker", { ...event.item.external, system: "acme.tracker" }],
	["no system", { ...event.item.external, system: undefined }],
	["another project", { ...event.item.external, projectId: "other-project" }],
	["no run", { ...event.item.external, runId: undefined }],
	["no ids", undefined],
] as const)(
	"acknowledges %s without looking up a portal run",
	async (_name, external) => {
		const body = JSON.stringify({
			...event,
			item: {
				...event.item,
				external,
			},
		});
		expect((await post(body, sign(body))).status).toBe(202);
		expect(m.findRun).not.toHaveBeenCalled();
		expect(m.signal).not.toHaveBeenCalled();
	},
);

it("rejects a malformed signed hint even when it names another source", async () => {
	const body = JSON.stringify({
		...event,
		item: {
			...event.item,
			external: { system: "acme.tracker", projectId: 42 },
		},
	});
	expect((await post(body, sign(body))).status).toBe(400);
	expect(m.findRun).not.toHaveBeenCalled();
	expect(m.signal).not.toHaveBeenCalled();
});

it("still wakes a portal run from the original notification format without a story ID", async () => {
	const body = JSON.stringify({
		...event,
		item: {
			...event.item,
			external: { ...event.item.external, storyId: undefined },
		},
	});
	expect((await post(body, sign(body))).status).toBe(202);
	expect(m.signal).toHaveBeenCalledWith("loopNudge");
});

it("wakes the run again for a repeated message", async () => {
	const body = JSON.stringify(event);
	await post(body, sign(body));
	await post(body, sign(body));
	expect(m.signal).toHaveBeenCalledTimes(2);
});

it("answers 503 when Temporal can't be reached, so the Loop sends it again", async () => {
	m.signal.mockRejectedValue(new Error("connection refused"));
	const body = JSON.stringify(event);
	expect((await post(body, sign(body))).status).toBe(503);
});

it("refuses a tampered body", async () => {
	const body = JSON.stringify(event);
	const signature = sign(body);
	const tampered = JSON.stringify({
		...event,
		item: { ...event.item, id: "item-2" },
	});
	expect((await post(tampered, signature)).status).toBe(401);
	expect(m.findRun).not.toHaveBeenCalled();
});

it("wakes nothing for an item of another connection's run", async () => {
	m.findRun.mockResolvedValue({
		id: "run-1",
		storyId: "story-1",
		workflowId: "coding-run-run-1",
		providerMetadata: {
			executionTarget: { connectionId: "other-loop" },
		},
	});
	const body = JSON.stringify(event);
	expect((await post(body, sign(body))).status).toBe(202);
	expect(m.signal).not.toHaveBeenCalled();
});

it("answers 400 to a signed message of another shape", async () => {
	const body = JSON.stringify({ type: "something.else" });
	expect((await post(body, sign(body))).status).toBe(400);
	expect(m.findRun).not.toHaveBeenCalled();
});

it("accepts the message when the workflow has ended", async () => {
	m.signal.mockRejectedValue(
		Object.assign(new Error("gone"), { name: "WorkflowNotFoundError" }),
	);
	const body = JSON.stringify(event);
	expect((await post(body, sign(body))).status).toBe(202);
});

it("refuses an oversized body before reading the connection", async () => {
	const body = JSON.stringify({ ...event, pad: "x".repeat(70_000) });
	expect((await post(body, sign(body))).status).toBe(413);
	expect(m.config).not.toHaveBeenCalled();
});

it("honours the rate limit", async () => {
	m.rateLimit.mockResolvedValue({
		allowed: false,
		statusCode: 429,
		resetInSeconds: 30,
	});
	const body = JSON.stringify(event);
	const response = await post(body, sign(body));
	expect(response.status).toBe(429);
	expect(m.config).not.toHaveBeenCalled();
});

it("accepts a signed pairing ping without looking for a run", async () => {
	const body = JSON.stringify({
		type: "loop.ping",
		id: "ping-1",
		at: new Date().toISOString(),
	});
	const response = await post(body, sign(body));
	expect(response.status).toBe(202);
	expect(m.findRun).not.toHaveBeenCalled();
	expect(m.signal).not.toHaveBeenCalled();
});

it("refuses a ping signed with another secret", async () => {
	const body = JSON.stringify({ type: "loop.ping", id: "ping-1" });
	const response = await post(body, sign(body, undefined, "another-secret"));
	expect(response.status).toBe(401);
});
