import { describe, expect, it } from "vitest";
import {
	findProviderCredentialRejection,
	ProviderCredentialRejectedError,
	providerCredentialMessage,
} from "../lib/provider-credential-error";

const apiCallError = (statusCode: number, message = "refused") =>
	Object.assign(new Error(message), {
		name: "AI_APICallError",
		statusCode,
		url: "https://api.example.com/v1/messages?key=secret",
	});

describe("findProviderCredentialRejection", () => {
	it("recognizes an AI SDK 401 and keeps only the host", () => {
		expect(findProviderCredentialRejection(apiCallError(401))).toEqual({
			status: 401,
			host: "api.example.com",
		});
	});

	it("recognizes a 403 from an Octokit-style error", () => {
		const err = Object.assign(new Error("Resource not accessible"), {
			status: 403,
			request: { url: "https://git.example.com/repos/a/b" },
		});
		expect(findProviderCredentialRejection(err)).toEqual({
			status: 403,
			host: "git.example.com",
		});
	});

	it("recognizes an axios-style response status", () => {
		const err = Object.assign(new Error("Request failed"), {
			response: { status: 401 },
			config: { url: "https://pm.example.com/api" },
		});
		expect(findProviderCredentialRejection(err)?.host).toBe(
			"pm.example.com",
		);
	});

	it("looks through retry wrappers, causes and aggregate errors", () => {
		const retry = Object.assign(new Error("Failed after 3 attempts"), {
			lastError: apiCallError(401),
		});
		const caused = new Error("outer", { cause: apiCallError(401) });
		const aggregate = new AggregateError([
			new Error("x"),
			apiCallError(403),
		]);
		expect(findProviderCredentialRejection(retry)?.status).toBe(401);
		expect(findProviderCredentialRejection(caused)?.status).toBe(401);
		expect(findProviderCredentialRejection(aggregate)?.status).toBe(403);
	});

	it("recognizes a provider's refusal words when no status survives", () => {
		expect(
			findProviderCredentialRejection(new Error("invalid x-api-key")),
		).toEqual({ status: 401 });
		expect(
			findProviderCredentialRejection(
				new Error("Incorrect API key provided"),
			),
		).toEqual({ status: 401 });
	});

	it("leaves defects, outages and rate limits alone", () => {
		expect(
			findProviderCredentialRejection(new TypeError("x is undefined")),
		).toBeNull();
		expect(findProviderCredentialRejection(apiCallError(500))).toBeNull();
		expect(findProviderCredentialRejection(apiCallError(429))).toBeNull();
		expect(
			findProviderCredentialRejection(
				apiCallError(403, "API rate limit exceeded"),
			),
		).toBeNull();
		expect(findProviderCredentialRejection(null)).toBeNull();
	});

	it("ignores Fabric's own session errors from its auth library", () => {
		const sessionError = Object.assign(new Error("Unauthorized"), {
			name: "APIError",
			status: "UNAUTHORIZED",
			statusCode: 401,
		});
		expect(findProviderCredentialRejection(sessionError)).toBeNull();
	});

	it("returns what an explicit ProviderCredentialRejectedError carries", () => {
		const err = new ProviderCredentialRejectedError({
			status: 401,
			host: "api.example.com",
		});
		expect(findProviderCredentialRejection(err)).toEqual({
			status: 401,
			host: "api.example.com",
		});
		expect(err.message).toContain(
			"api.example.com rejected the credential",
		);
	});
});

describe("providerCredentialMessage", () => {
	it("says it is configuration, and where to fix it", () => {
		const message = providerCredentialMessage({ status: 403 });
		expect(message).toContain("An external service refused access");
		expect(message).toContain("not an error in Fabric");
		expect(message).toContain("Settings");
	});
});
