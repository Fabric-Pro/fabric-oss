import { afterEach, expect, it, vi } from "vitest";
import { readAzureDevOpsTicketState } from "../src/azure-devops/story-items";

const target = { organization: "example-org", projectId: "project-1" };
function provider(id: number, project: string) {
	const fetchMock = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ id: target.projectId, name: "Example Project" }),
		)
		.mockResolvedValueOnce(
			Response.json({
				value: [
					{
						id,
						fields: {
							"System.TeamProject": project,
							"System.State": "Completed",
						},
					},
				],
			}),
		);
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}
afterEach(() => vi.unstubAllGlobals());
const read = () =>
	readAzureDevOpsTicketState(
		target,
		"example",
		7,
		new AbortController().signal,
	);
it("reads only team and state for the linked item", async () => {
	const fetchMock = provider(7, "Example Project");
	expect(await read()).toBe("Completed");
	const url = new URL(fetchMock.mock.calls[1][0]);
	expect(url.searchParams.get("fields")).toBe(
		"System.TeamProject,System.State",
	);
	expect(url.searchParams.get("ids")).toBe("7");
});
it.each([
	[7, "Other project"],
	[8, "Example Project"],
] as const)("rejects unrelated item %s in %s", async (id, project) => {
	provider(id, project);
	await expect(read()).rejects.toThrow();
});
