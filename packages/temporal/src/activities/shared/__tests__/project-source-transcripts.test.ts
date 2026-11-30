/**
 * `fabric_get_project_source` reads a Context-tab source by id. A Parlume
 * transcript or a confidential series' transcript is refused before its body
 * is read, as in project search and the agents' source reader.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	access: vi.fn(),
	getContext: vi.fn(),
	readBody: vi.fn(),
	confidential: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	getProjectAccessContext: h.access,
	getContextById: h.getContext,
	readProjectContextBodyPage: h.readBody,
	findConfidentialTranscriptContextIds: h.confidential,
}));

import { getProjectSource } from "../project-document-reads";

const context = { projectId: "project-1", userId: "reader-1" };

beforeEach(() => {
	vi.resetAllMocks();
	h.access.mockResolvedValue({ organizationId: "org-1" });
	h.getContext.mockResolvedValue({
		id: "context-1",
		projectId: "project-1",
		type: "MEETING_TRANSCRIPT",
		metadata: {},
	});
	h.confidential.mockResolvedValue(new Set());
});

describe("getProjectSource", () => {
	it("refuses a Parlume transcript without reading its body", async () => {
		h.confidential.mockResolvedValue(new Set(["context-1"]));

		const result = await getProjectSource({ source: "context-1" }, context);

		expect(result).toEqual({
			error: expect.stringContaining("Parlume meeting transcript"),
		});
		expect(h.confidential).toHaveBeenCalledWith({
			projectId: "project-1",
			contextIds: ["context-1"],
		});
		expect(h.readBody).not.toHaveBeenCalled();
	});

	it("reads any other source of the project", async () => {
		h.readBody.mockResolvedValue({
			hasReadableText: true,
			content: "Release plan",
			contentLength: 12,
			offset: 0,
			returnedLength: 12,
			hasMore: false,
		});

		const result = await getProjectSource({ source: "context-1" }, context);

		expect(result).toMatchObject({
			id: "context-1",
			content: "Release plan",
		});
		expect(h.readBody).toHaveBeenCalledTimes(1);
	});
});
