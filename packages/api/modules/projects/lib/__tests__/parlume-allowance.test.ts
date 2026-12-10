import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	allowanceCreate: vi.fn(),
	allowanceUrl: vi.fn(),
	log: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		parlumeAttendeeAllowance: {
			create: (...args: unknown[]) => mocks.allowanceCreate(...args),
		},
	},
	buildParlumeAllowanceUrl: (...args: unknown[]) =>
		mocks.allowanceUrl(...args),
}));

vi.mock("../../../../orpc/middleware/require-permission", () => ({
	userHasProjectPermission: vi.fn(),
}));

vi.mock("../parlume-log", () => ({
	parlumeLog: (...args: unknown[]) => mocks.log(...args),
}));

const {
	PARLUME_ALLOWANCE_LINK_TTL_MS,
	digestParlumeAllowanceToken,
	parlumeUnconfirmedAttendeeNotice,
} = await import("../parlume-allowance");

const session = {
	id: "session-1",
	projectId: "project-1",
	organizationId: "org-1",
};
const participant = {
	id: "8:teamsvisitor:guest-1",
	name: "Guest One guest@example.com",
};
const PAGE =
	"https://fabric.example/app/example-org/projects/project-1/parlume";

beforeEach(() => {
	vi.resetAllMocks();
	mocks.allowanceCreate.mockResolvedValue({ id: "allowance-1" });
	mocks.allowanceUrl.mockImplementation(
		async ({ token }: { token: string }) => `${PAGE}/allow/${token}`,
	);
});

describe("parlumeUnconfirmedAttendeeNotice", () => {
	it("stores a single-use link for this session and this exact participant, by the digest of its token only", async () => {
		const before = Date.now();

		const notice = await parlumeUnconfirmedAttendeeNotice({
			session,
			participant,
		});

		const { data } = mocks.allowanceCreate.mock.calls[0]?.[0] as {
			data: Record<string, unknown>;
		};
		const token = (
			mocks.allowanceUrl.mock.calls[0]?.[0] as { token: string }
		).token;
		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(data).toEqual({
			organizationId: "org-1",
			projectId: "project-1",
			blockedSessionId: "session-1",
			participantId: "8:teamsvisitor:guest-1",
			participantName: "Guest One",
			tokenDigest: createHash("sha256").update(token).digest("hex"),
			expiresAt: expect.any(Date),
		});
		expect(data.tokenDigest).toBe(digestParlumeAllowanceToken(token));
		expect(JSON.stringify(data)).not.toContain(token);
		const expiresAt = (data.expiresAt as Date).getTime();
		expect(expiresAt).toBeGreaterThanOrEqual(
			before + PARLUME_ALLOWANCE_LINK_TTL_MS,
		);
		expect(expiresAt).toBeLessThanOrEqual(
			Date.now() + PARLUME_ALLOWANCE_LINK_TTL_MS,
		);
		expect(PARLUME_ALLOWANCE_LINK_TTL_MS).toBe(30 * 60 * 1000);
		expect(mocks.allowanceUrl).toHaveBeenCalledWith({
			projectId: "project-1",
			organizationId: "org-1",
			token,
		});
		expect(notice).toBe(
			`I'm leaving to protect this project's information: I could not confirm that Guest One can see this project in Fabric. I answer only when everyone in the meeting can. A Fabric Editor or Admin of this project who is in this meeting can allow Guest One for this meeting only: [Allow Guest One](${PAGE}/allow/${token})`,
		);
		expect(notice).not.toContain("guest@example.com");
	});

	it("gives each refusal its own link", async () => {
		await parlumeUnconfirmedAttendeeNotice({ session, participant });
		await parlumeUnconfirmedAttendeeNotice({ session, participant });

		const [first, second] = mocks.allowanceUrl.mock.calls.map(
			([args]) => (args as { token: string }).token,
		);
		expect(first).not.toBe(second);
	});

	it("still says why Parlume leaves, without a link, when the link cannot be made", async () => {
		mocks.allowanceCreate.mockRejectedValue(new Error("database down"));

		const notice = await parlumeUnconfirmedAttendeeNotice({
			session,
			participant,
		});

		expect(notice).toBe(
			"I'm leaving to protect this project's information: I could not confirm that Guest One can see this project in Fabric. I answer only when everyone in the meeting can.",
		);
		expect(mocks.log).toHaveBeenCalledWith(
			"warn",
			"allowance.link_failed",
			expect.objectContaining({ sessionId: "session-1" }),
		);
	});

	it("leaves without a link when the project's address cannot be built", async () => {
		mocks.allowanceUrl.mockRejectedValue(
			new Error("The project's organization has no address."),
		);

		const notice = await parlumeUnconfirmedAttendeeNotice({
			session,
			participant,
		});

		expect(notice).not.toContain("Allow");
	});
});
