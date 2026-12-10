// @vitest-environment node
/**
 * The Teams events webhook authenticates before it touches anything: with no
 * secret configured in a deployed build it refuses every request, a missing or
 * wrong HMAC signature is refused, and a body that is not JSON is rejected
 * after a valid signature. None of these paths records a receipt or reaches
 * Temporal.
 */

import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	receiptCreateMany: vi.fn(),
	receiptCount: vi.fn(),
	linkedChannelFindFirst: vi.fn(),
	getTemporalClient: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		teamsEventReceipt: {
			createMany: mocks.receiptCreateMany,
			count: mocks.receiptCount,
		},
		projectLinkedTeamsChannel: { findFirst: mocks.linkedChannelFindFirst },
	},
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: mocks.getTemporalClient,
}));

import { NextRequest } from "next/server";

const SIGNING_SECRET = "example-signing-secret";
const MESSAGE_BODY = JSON.stringify({
	type: "message",
	id: "activity-1",
	text: "hello",
	conversation: { id: "conversation-1", conversationType: "personal" },
});

/**
 * The route reads its secrets once at module load, so each case stubs the
 * environment first and then imports a fresh copy.
 */
async function loadRoute(env: {
	signingSecret: string;
	verificationToken: string;
	nodeEnv: string;
}) {
	vi.stubEnv("TEAMS_BOT_SIGNING_SECRET", env.signingSecret);
	vi.stubEnv("TEAMS_WEBHOOK_VERIFICATION_TOKEN", env.verificationToken);
	vi.stubEnv("NODE_ENV", env.nodeEnv);
	vi.resetModules();
	return import("../../app/api/webhooks/teams/events/route");
}

function sign(body: string, secret = SIGNING_SECRET) {
	return createHmac("sha256", secret).update(body).digest("hex");
}

function teamsRequest(body: string, headers: Record<string, string> = {}) {
	return new NextRequest("https://example.com/api/webhooks/teams/events", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body,
	});
}

function expectNothingRecorded() {
	expect(mocks.receiptCreateMany).not.toHaveBeenCalled();
	expect(mocks.receiptCount).not.toHaveBeenCalled();
	expect(mocks.linkedChannelFindFirst).not.toHaveBeenCalled();
	expect(mocks.getTemporalClient).not.toHaveBeenCalled();
}

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("POST /api/webhooks/teams/events authentication", () => {
	it("refuses every request in a deployed build with no secret or token configured", async () => {
		const { POST } = await loadRoute({
			signingSecret: "",
			verificationToken: "",
			nodeEnv: "production",
		});

		const response = await POST(
			teamsRequest(MESSAGE_BODY, {
				"x-teams-signature": sign(MESSAGE_BODY),
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "Webhook authentication not configured",
		});
		expectNothingRecorded();
	});

	it("refuses a request with no HMAC signature", async () => {
		const { POST } = await loadRoute({
			signingSecret: SIGNING_SECRET,
			verificationToken: "",
			nodeEnv: "production",
		});

		const response = await POST(teamsRequest(MESSAGE_BODY));

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "Missing HMAC signature",
		});
		expectNothingRecorded();
	});

	it("refuses a request signed with another secret", async () => {
		const { POST } = await loadRoute({
			signingSecret: SIGNING_SECRET,
			verificationToken: "",
			nodeEnv: "production",
		});

		const response = await POST(
			teamsRequest(MESSAGE_BODY, {
				"x-teams-signature": sign(MESSAGE_BODY, "another-secret"),
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "Invalid HMAC signature",
		});
		expectNothingRecorded();
	});

	it("refuses a signature that is not hex of the right length", async () => {
		const { POST } = await loadRoute({
			signingSecret: SIGNING_SECRET,
			verificationToken: "",
			nodeEnv: "production",
		});

		const response = await POST(
			teamsRequest(MESSAGE_BODY, {
				"x-teams-signature": "not-a-signature",
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "Invalid HMAC signature",
		});
		expectNothingRecorded();
	});

	it("refuses a signature computed over a different body", async () => {
		const { POST } = await loadRoute({
			signingSecret: SIGNING_SECRET,
			verificationToken: "",
			nodeEnv: "production",
		});

		const response = await POST(
			teamsRequest(MESSAGE_BODY, {
				"x-teams-signature": sign(`${MESSAGE_BODY} `),
			}),
		);

		expect(response.status).toBe(401);
		expectNothingRecorded();
	});

	it("refuses a wrong verification token", async () => {
		const { POST } = await loadRoute({
			signingSecret: "",
			verificationToken: "example-verification-token",
			nodeEnv: "production",
		});

		const response = await POST(
			teamsRequest(MESSAGE_BODY, {
				"x-teams-verification-token": "another-token",
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "Invalid verification token",
		});
		expectNothingRecorded();
	});

	it("rejects a validly signed body that is not JSON", async () => {
		const { POST } = await loadRoute({
			signingSecret: SIGNING_SECRET,
			verificationToken: "",
			nodeEnv: "production",
		});
		const body = "{not json";

		const response = await POST(
			teamsRequest(body, { "x-teams-signature": sign(body) }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "Invalid JSON" });
		expectNothingRecorded();
	});

	it("accepts a validly signed setup activity without recording a receipt", async () => {
		const { POST } = await loadRoute({
			signingSecret: SIGNING_SECRET,
			verificationToken: "",
			nodeEnv: "production",
		});
		const body = JSON.stringify({
			type: "conversationUpdate",
			id: "setup-1",
		});

		const response = await POST(
			teamsRequest(body, { "x-teams-signature": sign(body) }),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			status: 200,
			body: { type: "message", text: "Bot is ready" },
		});
		expectNothingRecorded();
	});
});
