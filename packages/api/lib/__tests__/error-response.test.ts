import { describe, expect, it } from "vitest";
import { providerCredentialErrorBody } from "../error-response";

describe("providerCredentialErrorBody", () => {
	it("answers a provider's refused key with the reason and the host only", () => {
		const err = Object.assign(new Error("invalid x-api-key"), {
			statusCode: 401,
			url: "https://api.example.com/v1/messages?key=secret",
		});

		const body = providerCredentialErrorBody(err);

		expect(body?.error).toMatchObject({
			code: "PRECONDITION_FAILED",
			reason: "provider_credential_rejected",
			providerStatus: 401,
			providerHost: "api.example.com",
		});
		expect(JSON.stringify(body)).not.toContain("secret");
	});

	it("leaves an application defect to the 500 path", () => {
		expect(
			providerCredentialErrorBody(new TypeError("x is undefined")),
		).toBeNull();
	});
});
