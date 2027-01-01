import { afterEach, expect, it, vi } from "vitest";
import { createJinaClient } from "../jina-client";

afterEach(() => {
	vi.unstubAllGlobals();
});

it.each([
	[undefined, "https://s.jina.ai/a%20b"],
	[3, "https://s.jina.ai/a%20b?num=3"],
])("asked for %s results, requests %s", async (maxResults, url) => {
	const fetchMock = vi.fn(async () => new Response("results"));
	vi.stubGlobal("fetch", fetchMock);

	await createJinaClient({ apiKey: "example" }).search("a b", maxResults);

	expect(fetchMock).toHaveBeenCalledWith(url, expect.anything());
});
