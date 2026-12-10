import { ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ZodType } from "zod";

const { handlers, inputs, permissions, mocks } = vi.hoisted(() => {
	const handlers: Record<string, (...args: never[]) => Promise<unknown>> = {};
	const inputs: { audience?: ZodType } = {};
	const permissions: string[] = [];
	const mocks = {
		requireProject: vi.fn(),
		linkedMeetingFindFirst: vi.fn(),
		assess: vi.fn(),
	};
	return { handlers, inputs, permissions, mocks };
});

vi.mock("@repo/database", () => ({
	db: {
		projectLinkedMeeting: {
			findFirst: (...args: unknown[]) =>
				mocks.linkedMeetingFindFirst(...args),
		},
	},
}));
vi.mock("../../../lib/parlume-audience", () => ({
	assessParlumeAudience: mocks.assess,
}));
vi.mock("../sessions", () => ({
	requireParlumeProject: mocks.requireProject,
}));
vi.mock("../../../../../orpc/procedures", () => {
	const chainable: Record<string, unknown> = {};
	Object.assign(chainable, {
		use: () => chainable,
		route: () => chainable,
		input: (schema: ZodType) => {
			inputs.audience = schema;
			return chainable;
		},
		handler: (handler: (...args: never[]) => Promise<unknown>) => {
			handlers.audience = handler;
			return { _handler: handler };
		},
	});
	return {
		tenantProtectedProcedure: chainable,
		Permissions: {
			PROJECT_READ: "read",
			PROJECT_MEMBERS_MANAGE: "members:manage",
		},
		requireProjectPermission: (permission: string) => {
			permissions.push(permission);
			return chainable;
		},
	};
});

await import("../audience");

const meetingUrl =
	"https://teams.microsoft.com/l/meetup-join/19%3ameeting_example%40thread.v2/0";
const clean = {
	complete: true,
	incompleteReason: null,
	restricted: [],
	checked: 2,
};

type Handler = (input: {
	input: { projectId: string; meetingUrl?: string; linkedMeetingId?: string };
	context: { user: { id: string } };
}) => Promise<Record<string, unknown>>;
const call = (input: { meetingUrl?: string; linkedMeetingId?: string }) =>
	(handlers.audience as unknown as Handler)({
		input: { projectId: "project-1", ...input },
		context: { user: { id: "inviter-1" } },
	});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.requireProject.mockResolvedValue({
		id: "project-1",
		organizationId: "org-1",
	});
	mocks.assess.mockResolvedValue(clean);
});

describe("assessParlumeAudienceProcedure", () => {
	it("needs the same permission as inviting Parlume", () => {
		expect(permissions).toEqual(["members:manage"]);
	});

	it.each([
		[{ projectId: "project-1", meetingUrl }, true],
		[
			{
				projectId: "project-1",
				organizationId: "org-1",
				linkedMeetingId: "series-1",
			},
			true,
		],
		[{ projectId: "project-1" }, false],
		[
			{ projectId: "project-1", meetingUrl, linkedMeetingId: "series-1" },
			false,
		],
		[{ projectId: "project-1", meetingUrl: "not a link" }, false],
		[{ projectId: "project-1", linkedMeetingId: "" }, false],
		[{ projectId: "project-1", organizationId: null, meetingUrl }, false],
	])(
		"takes exactly one of a meeting link or a linked series: %j is %s",
		(input, valid) => {
			expect(inputs.audience?.safeParse(input).success).toBe(valid);
		},
	);

	it("checks a pasted meeting link as the caller, in the project's organization", async () => {
		await expect(call({ meetingUrl })).resolves.toEqual(clean);
		expect(mocks.requireProject).toHaveBeenCalledWith("project-1");
		expect(mocks.assess).toHaveBeenCalledWith({
			projectId: "project-1",
			organizationId: "org-1",
			userId: "inviter-1",
			meetingUrl,
		});
	});

	it("checks a linked series by the join link stored for this project", async () => {
		mocks.linkedMeetingFindFirst.mockResolvedValue({
			joinUrl: meetingUrl,
			source: "TEAMS",
		});

		await call({ linkedMeetingId: "series-1" });

		expect(mocks.linkedMeetingFindFirst).toHaveBeenCalledWith({
			where: { id: "series-1", projectId: "project-1" },
			select: { joinUrl: true, source: true },
		});
		expect(mocks.assess).toHaveBeenCalledWith(
			expect.objectContaining({ meetingUrl }),
		);
	});

	it("does not find another project's linked series", async () => {
		mocks.linkedMeetingFindFirst.mockResolvedValue(null);

		await expect(
			call({ linkedMeetingId: "other-series" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.assess).not.toHaveBeenCalled();
	});

	it("is incomplete for an uploaded transcript's row, without asking Microsoft", async () => {
		mocks.linkedMeetingFindFirst.mockResolvedValue({
			joinUrl: "upload:example",
			source: "UPLOAD",
		});

		await expect(call({ linkedMeetingId: "series-1" })).resolves.toEqual({
			complete: false,
			incompleteReason: "not_found",
			restricted: [],
			checked: 0,
		});
		expect(mocks.assess).not.toHaveBeenCalled();
	});

	it("refuses when Parlume is not enabled for the project's organization", async () => {
		mocks.requireProject.mockRejectedValue(
			new ORPCError("NOT_FOUND", {
				message: "Parlume meeting invitations are not enabled.",
			}),
		);

		await expect(call({ meetingUrl })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(mocks.assess).not.toHaveBeenCalled();
	});
});
