/**
 * Authority session handlers: every read and decision is scoped to the
 * calling user and the resolved organization, a session the caller cannot see
 * is NOT_FOUND, a session in the wrong state is refused before any write, and
 * a concurrent decision is reported as CONFLICT rather than success.
 */
import { ORPCError } from "@orpc/server";
import { AuthoritySessionConflictError } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getAuthoritySession: vi.fn(),
	listAuthoritySessions: vi.fn(),
	approveAuthoritySession: vi.fn(),
	denyAuthoritySession: vi.fn(),
	revokeAuthoritySession: vi.fn(),
}));

vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		getAuthoritySession: mocks.getAuthoritySession,
		listAuthoritySessions: mocks.listAuthoritySessions,
		approveAuthoritySession: mocks.approveAuthoritySession,
		denyAuthoritySession: mocks.denyAuthoritySession,
		revokeAuthoritySession: mocks.revokeAuthoritySession,
	};
});

import {
	approveAuthoritySessionProcedure,
	denyAuthoritySessionProcedure,
	getAuthoritySessionProcedure,
	listAuthoritySessionsProcedure,
	revokeAuthoritySessionProcedure,
} from "../authority";

const USER = "user-1";
const ORG = "example-org";
const SESSION_ID = "authority-session-1";

function callHandler(procedure: unknown, input: Record<string, unknown>) {
	return (
		procedure as {
			"~orpc": {
				handler: (options: {
					input: unknown;
					context: unknown;
					errors: unknown;
				}) => Promise<unknown>;
			};
		}
	)["~orpc"].handler({
		input,
		context: {
			user: { id: USER, email: "dev@example.com", name: "Dev" },
			session: { id: "session-1", activeOrganizationId: ORG },
		},
		errors: {},
	});
}

async function rejection(
	promise: Promise<unknown>,
): Promise<ORPCError<string, unknown>> {
	const error = await promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);
	if (!(error instanceof ORPCError)) {
		throw new Error(`expected an ORPCError, got ${String(error)}`);
	}
	return error;
}

function session(status: string) {
	return { id: SESSION_ID, userId: USER, organizationId: ORG, status };
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("listAuthoritySessionsProcedure", () => {
	it("lists only the calling user's sessions in the resolved organization", async () => {
		mocks.listAuthoritySessions.mockResolvedValue([]);

		await callHandler(listAuthoritySessionsProcedure, {
			organizationId: ORG,
			status: "PENDING",
			limit: 20,
			offset: 0,
		});

		expect(mocks.listAuthoritySessions).toHaveBeenCalledWith({
			userId: USER,
			organizationId: ORG,
			status: "PENDING",
			limit: 20,
			offset: 0,
		});
	});
});

describe("getAuthoritySessionProcedure", () => {
	it("returns NOT_FOUND for a session the caller cannot see", async () => {
		mocks.getAuthoritySession.mockResolvedValue(null);

		const error = await rejection(
			callHandler(getAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("NOT_FOUND");
		expect(mocks.getAuthoritySession).toHaveBeenCalledWith(
			SESSION_ID,
			USER,
			ORG,
		);
	});
});

describe("approveAuthoritySessionProcedure", () => {
	it("returns NOT_FOUND and approves nothing for another user's or organization's session", async () => {
		mocks.getAuthoritySession.mockResolvedValue(null);

		const error = await rejection(
			callHandler(approveAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("NOT_FOUND");
		expect(mocks.getAuthoritySession).toHaveBeenCalledWith(
			SESSION_ID,
			USER,
			ORG,
		);
		expect(mocks.approveAuthoritySession).not.toHaveBeenCalled();
	});

	it("refuses a session that is no longer PENDING", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("ACTIVE"));

		const error = await rejection(
			callHandler(approveAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("BAD_REQUEST");
		expect(error.message).toBe(
			'Cannot approve session with status "ACTIVE"',
		);
		expect(mocks.approveAuthoritySession).not.toHaveBeenCalled();
	});

	it("maps a concurrent decision to CONFLICT", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("PENDING"));
		mocks.approveAuthoritySession.mockRejectedValue(
			new AuthoritySessionConflictError(
				SESSION_ID,
				"REVOKED",
				"is REVOKED",
			),
		);

		const error = await rejection(
			callHandler(approveAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("CONFLICT");
		expect(error.message).toBe(
			`Authority session ${SESSION_ID} is REVOKED`,
		);
	});

	it("rethrows an unrelated failure unchanged", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("PENDING"));
		const failure = new Error("database unavailable");
		mocks.approveAuthoritySession.mockRejectedValue(failure);

		await expect(
			callHandler(approveAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		).rejects.toBe(failure);
	});

	it("approves within the caller's user and organization", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("PENDING"));
		mocks.approveAuthoritySession.mockResolvedValue(session("ACTIVE"));

		const result = await callHandler(approveAuthoritySessionProcedure, {
			sessionId: SESSION_ID,
			organizationId: ORG,
			instructions: "Read-only access",
		});

		expect(result).toEqual(session("ACTIVE"));
		expect(mocks.approveAuthoritySession).toHaveBeenCalledWith(
			SESSION_ID,
			USER,
			"Read-only access",
			{ organizationId: ORG },
		);
	});
});

describe("denyAuthoritySessionProcedure", () => {
	it("returns NOT_FOUND and denies nothing for a session the caller cannot see", async () => {
		mocks.getAuthoritySession.mockResolvedValue(null);

		const error = await rejection(
			callHandler(denyAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("NOT_FOUND");
		expect(mocks.denyAuthoritySession).not.toHaveBeenCalled();
	});

	it("refuses a session that is no longer PENDING", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("REVOKED"));

		const error = await rejection(
			callHandler(denyAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("BAD_REQUEST");
		expect(error.message).toBe('Cannot deny session with status "REVOKED"');
		expect(mocks.denyAuthoritySession).not.toHaveBeenCalled();
	});

	it("maps a conflict error to CONFLICT", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("PENDING"));
		mocks.denyAuthoritySession.mockRejectedValue(
			new AuthoritySessionConflictError(
				SESSION_ID,
				null,
				"was not found",
			),
		);

		const error = await rejection(
			callHandler(denyAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("CONFLICT");
	});

	it("reports an expired request as CONFLICT, not success", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("PENDING"));
		mocks.denyAuthoritySession.mockResolvedValue({
			transitioned: false,
			previousStatus: "PENDING",
			outcome: "expired",
		});

		const error = await rejection(
			callHandler(denyAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("CONFLICT");
		expect(error.message).toBe(
			`Authority session ${SESSION_ID} expired before it was denied`,
		);
	});

	it("denies within the caller's user and organization", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("PENDING"));
		mocks.denyAuthoritySession.mockResolvedValue({
			transitioned: true,
			previousStatus: "PENDING",
			outcome: "withdrawn",
		});

		const result = await callHandler(denyAuthoritySessionProcedure, {
			sessionId: SESSION_ID,
			organizationId: ORG,
			reason: "Not needed",
		});

		expect(result).toEqual({ success: true });
		expect(mocks.denyAuthoritySession).toHaveBeenCalledWith(
			SESSION_ID,
			USER,
			"Not needed",
			{ organizationId: ORG },
		);
	});
});

describe("revokeAuthoritySessionProcedure", () => {
	it("returns NOT_FOUND and revokes nothing for a session the caller cannot see", async () => {
		mocks.getAuthoritySession.mockResolvedValue(null);

		const error = await rejection(
			callHandler(revokeAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("NOT_FOUND");
		expect(mocks.getAuthoritySession).toHaveBeenCalledWith(
			SESSION_ID,
			USER,
			ORG,
		);
		expect(mocks.revokeAuthoritySession).not.toHaveBeenCalled();
	});

	it("refuses a session that is not ACTIVE", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("PENDING"));

		const error = await rejection(
			callHandler(revokeAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("BAD_REQUEST");
		expect(error.message).toBe(
			'Cannot revoke session with status "PENDING"',
		);
		expect(mocks.revokeAuthoritySession).not.toHaveBeenCalled();
	});

	it("maps a conflict error to CONFLICT", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("ACTIVE"));
		mocks.revokeAuthoritySession.mockRejectedValue(
			new AuthoritySessionConflictError(
				SESSION_ID,
				null,
				"was not found",
			),
		);

		const error = await rejection(
			callHandler(revokeAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("CONFLICT");
	});

	it("reports a session completed in the meantime as CONFLICT, not success", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("ACTIVE"));
		mocks.revokeAuthoritySession.mockResolvedValue({
			transitioned: false,
			previousStatus: "COMPLETED",
			outcome: "already-final",
		});

		const error = await rejection(
			callHandler(revokeAuthoritySessionProcedure, {
				sessionId: SESSION_ID,
				organizationId: ORG,
			}),
		);

		expect(error.code).toBe("CONFLICT");
		expect(error.message).toBe(
			`Authority session ${SESSION_ID} is COMPLETED; nothing to revoke`,
		);
	});

	it("revokes within the caller's user and organization", async () => {
		mocks.getAuthoritySession.mockResolvedValue(session("ACTIVE"));
		mocks.revokeAuthoritySession.mockResolvedValue({
			transitioned: true,
			previousStatus: "ACTIVE",
			outcome: "withdrawn",
		});

		const result = await callHandler(revokeAuthoritySessionProcedure, {
			sessionId: SESSION_ID,
			organizationId: ORG,
		});

		expect(result).toEqual({ success: true });
		expect(mocks.revokeAuthoritySession).toHaveBeenCalledWith(
			SESSION_ID,
			USER,
			{ organizationId: ORG },
		);
	});
});
