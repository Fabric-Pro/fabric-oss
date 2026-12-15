import { afterEach, expect, it, vi } from "vitest";
import {
	discoverMicrosoftResources,
	fetchMicrosoftResourceDocuments,
} from "../knowledge";

const credentials = { accessToken: "example-token" };

afterEach(() => vi.unstubAllGlobals());

it("keeps drive and traversal item IDs in separate segments for metadata and content", async () => {
	const fetchMock = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ name: "example.txt" }))
		.mockResolvedValueOnce(new Response("example"));
	vi.stubGlobal("fetch", fetchMock);
	await fetchMicrosoftResourceDocuments({
		connectorId: "example-connector",
		credentials,
		resource: {
			id: "example-resource",
			name: "example.txt",
			type: "microsoft-drive-item",
			metadata: { driveId: "drive/one", itemId: "../../x" },
		},
	});
	const path = "/v1.0/drives/drive%2Fone/items/..%2F..%2Fx";
	expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
		path,
		`${path}/content`,
	]);
});

function discoverSite(id: string) {
	return discoverMicrosoftResources({
		credentials,
		providerConfig: {
			includeOneDrive: false,
			includeSharePoint: true,
			siteIds: [id],
		},
	});
}

it.each(["", ".", ".."])("rejects site segment %j before fetch", async (id) => {
	const fetchMock = vi.fn();
	vi.stubGlobal("fetch", fetchMock);
	await expect(discoverSite(id)).rejects.toThrow(
		"Invalid Microsoft Graph ID",
	);
	expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
	["../../x", "..%2F..%2Fx"],
	["example.com,site/one,web?#", "example.com,site%2Fone,web%3F%23"],
])(
	"preserves commas and encodes delimiters in both lookups for site %s",
	async (id, segment) => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ id }))
			.mockResolvedValueOnce(Response.json({ value: [] }));
		vi.stubGlobal("fetch", fetchMock);
		await discoverSite(id);
		const path = `/v1.0/sites/${segment}`;
		expect(
			fetchMock.mock.calls.map(([url]) => new URL(url).pathname),
		).toEqual([path, `${path}/drive/root/children`]);
	},
);
