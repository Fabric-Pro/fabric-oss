import { expect, it, vi } from "vitest";
import { privateStoryRuns } from "../private-story-runs";
import { stripInternalStoryFieldsFromMany } from "../strip-internal-story-fields";

const servers = vi.hoisted(() => vi.fn());
vi.mock("@repo/database", () => ({
	db: { projectRemoteAgentServer: { findMany: servers } },
}));
function run(id: string) {
	return {
		id,
		provider: "LOOP",
		status: "COMPLETED",
		providerMetadata: {
			executionTarget: { connectionId: `remote-${id}` },
			model: "private-model",
		},
	};
}
it("checks personal and team scope once across stories and tasks without returning bindings", async () => {
	const stories = [
		{
			codingRuns: [run("personal")],
			tasks: [{ codingRuns: [run("hidden")] }],
		},
		{ codingRuns: [run("team")] },
		{ codingRuns: [run("other")] },
	];
	servers.mockResolvedValueOnce([
		{
			id: "remote-personal",
			projectId: "p",
			scope: "PRIVATE",
			kind: "FABRIC_LOOP",
		},
		{
			id: "remote-team",
			projectId: "p",
			scope: "TEAM",
			kind: "FABRIC_LOOP",
		},
		{
			id: "remote-other",
			projectId: "elsewhere",
			scope: "TEAM",
			kind: "FABRIC_LOOP",
		},
	]);
	const privateIds = await privateStoryRuns(stories, "p", "member");
	expect(servers).toHaveBeenCalledTimes(1);
	expect(servers).toHaveBeenCalledWith(
		expect.objectContaining({
			where: {
				id: {
					in: [
						"remote-personal",
						"remote-hidden",
						"remote-team",
						"remote-other",
					],
				},
				projectId: { in: ["p"] },
				OR: [{ userId: "member" }, { scope: "TEAM" }],
			},
		}),
	);
	expect(privateIds).toEqual(new Set(["hidden", "other"]));
	const result = stripInternalStoryFieldsFromMany(stories, privateIds);
	expect(result[0].tasks?.[0].codingRuns[0].providerMetadata).toEqual({
		executionRuntime: "fabric-loop",
		privateSession: true,
	});
	expect(result[1].codingRuns[0].providerMetadata).toEqual({
		executionRuntime: "fabric-loop",
	});
	expect(JSON.stringify(result)).not.toMatch(/remote-|private-model/);
	expect(stories[0].codingRuns[0]).toEqual(run("personal"));
});
it("retains an explicit private marker and needs no lookup without remote bindings", async () => {
	servers.mockClear();
	expect(
		await privateStoryRuns(
			[
				{
					codingRuns: [
						{
							...run("local"),
							providerMetadata: { privateSession: true },
						},
					],
				},
			],
			"p",
			"member",
		),
	).toEqual(new Set(["local"]));
	expect(servers).not.toHaveBeenCalled();
});
it("does not offer a review when the visibility lookup fails", async () => {
	servers.mockRejectedValueOnce(new Error("offline"));
	const stories = [
		{
			codingRuns: [run("example")],
			tasks: [{ codingRuns: [run("child")] }],
		},
	];
	const privateIds = await privateStoryRuns(stories, "p", "member");
	expect(privateIds).toEqual(new Set(["example", "child"]));
	const [story] = stripInternalStoryFieldsFromMany(stories, privateIds);
	expect(story.codingRuns[0]).toMatchObject({
		status: "COMPLETED",
		providerMetadata: { privateSession: true },
	});
});
