/** Encode one raw Graph ID. URL parsing normalizes even unescaped dot segments. */
export function graphSegment(id: string): string {
	const segment = encodeURIComponent(id);
	if (segment === "" || segment === "." || segment === "..") {
		throw new Error("Invalid Microsoft Graph ID");
	}
	return segment;
}

/** A site id is `host,siteGuid,webGuid`; its commas stay as they are. */
export function siteSegment(siteId: string): string {
	return graphSegment(siteId).replaceAll("%2C", ",");
}
