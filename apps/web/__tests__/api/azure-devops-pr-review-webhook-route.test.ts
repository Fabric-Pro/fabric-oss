/**
 * The Azure DevOps pull-request webhook ROUTE, at the HTTP layer.
 *
 * It shares the GitHub route's front door: a flood and an oversized body are
 * refused BEFORE anything is read or authenticated, because the endpoint is
 * reachable unauthenticated. What is its own is which headers carry the
 * secret through to the handler.
 */

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	handleAzureDevOpsPullRequestWebhook,
	checkRateLimit,
	recordRouteRefusalDelivery,
} = vi.hoisted(() => ({
	handleAzureDevOpsPullRequestWebhook: vi.fn(),
	checkRateLimit: vi.fn(),
	recordRouteRefusalDelivery: vi.fn(),
}));

vi.mock(
	"@repo/api/modules/projects/procedures/pr-review/pull-request-webhook-deliveries",
	() => ({
		recordRouteRefusalDelivery: (...a: unknown[]) =>
			recordRouteRefusalDelivery(...a),
	}),
);

vi.mock(
	"@repo/api/modules/projects/procedures/pr-review/azure-devops-adapter",
	() => ({
		handleAzureDevOpsPullRequestWebhook: (...a: unknown[]) =>
			handleAzureDevOpsPullRequestWebhook(...a),
	}),
);
vi.mock("@repo/api/lib/rate-limit", () => ({
	checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
	RATE_LIMIT_PRESETS: { webhook: { limit: 60, windowMs: 60_000 } },
}));

import {
	GET,
	POST,
} from "../../app/api/webhooks/azure-devops/pull-request/[projectId]/route";

function request(body: string, headers: Record<string, string> = {}) {
	return new NextRequest(
		"http://localhost/api/webhooks/azure-devops/pull-request/proj-1",
		{
			method: "POST",
			body,
			headers: { "content-type": "application/json", ...headers },
		},
	);
}

const params = { params: Promise.resolve({ projectId: "proj-1" }) };

describe("the Azure DevOps endpoint's front door", () => {
	it("refuses a flood before reading or authenticating anything", async () => {
		checkRateLimit.mockResolvedValue({
			allowed: false,
			statusCode: 429,
			resetInSeconds: 30,
		});

		const res = await POST(request("{}"), params);

		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("30");
		expect((await res.json()).reason).toBe("rate-limited");
		expect(handleAzureDevOpsPullRequestWebhook).not.toHaveBeenCalled();
	});

	it("keys the rate limit apart from the GitHub endpoint's", async () => {
		checkRateLimit.mockResolvedValue({
			allowed: false,
			statusCode: 429,
			resetInSeconds: 1,
		});

		await POST(request("{}"), params);

		expect(checkRateLimit.mock.calls[0][0]).toMatch(
			/^ado-pr-review-webhook:proj-1:/,
		);
	});

	it("refuses an oversized body from its declared length", async () => {
		checkRateLimit.mockResolvedValue({ allowed: true });

		const res = await POST(
			request("{}", { "content-length": String(2 * 1024 * 1024) }),
			params,
		);

		expect(res.status).toBe(413);
		expect((await res.json()).reason).toBe("payload-too-large");
		expect(handleAzureDevOpsPullRequestWebhook).not.toHaveBeenCalled();
	});

	it("refuses an oversized body that lied about its length", async () => {
		checkRateLimit.mockResolvedValue({ allowed: true });

		const res = await POST(
			request(`{"pad":"${"x".repeat(1024 * 1024 + 10)}"}`),
			params,
		);

		expect(res.status).toBe(413);
		expect(handleAzureDevOpsPullRequestWebhook).not.toHaveBeenCalled();
	});

	it("answers 400 for a body that is not JSON", async () => {
		checkRateLimit.mockResolvedValue({ allowed: true });

		const res = await POST(request("not json"), params);

		expect(res.status).toBe(400);
		expect(handleAzureDevOpsPullRequestWebhook).not.toHaveBeenCalled();
	});

	it("passes the project, both secret carriers and the payload through", async () => {
		checkRateLimit.mockResolvedValue({ allowed: true });
		handleAzureDevOpsPullRequestWebhook.mockResolvedValue({
			status: 401,
			handled: false,
			reason: "invalid-secret",
		});

		const res = await POST(
			request('{"eventType":"git.pullrequest.created"}', {
				authorization: "Basic dXNlcjpzZWNyZXQ=",
				"x-fabric-webhook-secret": "header-secret",
			}),
			params,
		);

		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({
			handled: false,
			reason: "invalid-secret",
			projects: 0,
		});
		expect(handleAzureDevOpsPullRequestWebhook).toHaveBeenCalledWith({
			projectId: "proj-1",
			authorization: "Basic dXNlcjpzZWNyZXQ=",
			secretHeader: "header-secret",
			payload: { eventType: "git.pullrequest.created" },
		});
	});

	it("answers the GET probe so the URL can be saved", async () => {
		const res = await GET();

		expect(res.status).toBe(200);
	});
});

describe("the Azure DevOps endpoint logs what its front door refuses", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([
		[
			"a flood",
			() =>
				checkRateLimit.mockResolvedValue({
					allowed: false,
					statusCode: 429,
					resetInSeconds: 30,
				}),
			() => request("{}"),
			"rate-limited",
			429,
		],
		[
			"an oversized body",
			() => checkRateLimit.mockResolvedValue({ allowed: true }),
			() => request("{}", { "content-length": String(2 * 1024 * 1024) }),
			"payload-too-large",
			413,
		],
		[
			"a body that is not JSON",
			() => checkRateLimit.mockResolvedValue({ allowed: true }),
			() => request("not json"),
			"invalid-json",
			400,
		],
	])(
		"records %s once, without calling the handler",
		async (_name, arrange, build, reason, status) => {
			arrange();

			const res = await POST(build(), params);

			expect(res.status).toBe(status);
			// The event name and delivery id travel inside the body, which a
			// refused delivery has not had read or cannot be parsed.
			expect(recordRouteRefusalDelivery).toHaveBeenCalledTimes(1);
			expect(recordRouteRefusalDelivery).toHaveBeenCalledWith({
				projectId: "proj-1",
				provider: "AZURE_DEVOPS",
				eventType: "unknown",
				deliveryId: null,
				reason,
				httpStatus: status,
			});
			expect(handleAzureDevOpsPullRequestWebhook).not.toHaveBeenCalled();
		},
	);
});
