/** A tenant membership alone never grants access to someone else's consent record. */
export function buildPeerTimePolicies() {
	const table = '"public"."time_tracking_peer_access"';
	const row = '"time_tracking_peer_access"';
	const user = "current_setting('app.user_id',true)";
	function eligible(side: "owner" | "viewer" | "either") {
		const activeOwner = `(ou.banned IS NOT TRUE OR ou."banExpires" <= timezone('UTC',statement_timestamp()))`;
		const activeViewer = `(vu.banned IS NOT TRUE OR vu."banExpires" <= timezone('UTC',statement_timestamp()))`;
		const actor =
			side === "either"
				? `((${user} = o."userId" AND ${activeOwner}) OR (${user} = v."userId" AND ${activeViewer}))`
				: `${user} = ${side === "viewer" ? "v" : "o"}."userId" AND ${activeOwner} AND ${activeViewer}`;
		return `current_setting('app.tenant_type',true) = 'organization'
		  AND ${row}."organizationId" = current_setting('app.tenant_id',true) AND EXISTS (
		    SELECT 1 FROM "project" p JOIN "organization" org ON org.id = p."organizationId"
		      JOIN "project_member" o ON o."projectId" = p.id AND o.id = ${row}."ownerMemberId"
		      JOIN "project_member" v ON v."projectId" = p.id AND v.id = ${row}."viewerMemberId"
		      JOIN "member" om ON om."organizationId" = org.id AND om."userId" = o."userId"
		      JOIN "member" vm ON vm."organizationId" = org.id AND vm."userId" = v."userId"
		      JOIN "user" ou ON ou.id = o."userId" JOIN "user" vu ON vu.id = v."userId"
		    WHERE p.id = ${row}."projectId" AND p."organizationId" = ${row}."organizationId"
		      AND om.id = ${row}."ownerOrgMemberId" AND vm.id = ${row}."viewerOrgMemberId"
		      AND org."timeSharingEpoch" = ${row}."orgEpoch" AND p."timeSharingEpoch" = ${row}."projectEpoch"
		      AND o."timeSharingEpoch" = ${row}."ownerEpoch" AND v."timeSharingEpoch" = ${row}."viewerEpoch"
		      AND org."deletedAt" IS NULL AND p."deletedAt" IS NULL
		      AND o."acceptedAt" IS NOT NULL AND v."acceptedAt" IS NOT NULL
		      AND (o."expiresAt" IS NULL OR o."expiresAt" > timezone('UTC',statement_timestamp()))
		      AND (v."expiresAt" IS NULL OR v."expiresAt" > timezone('UTC',statement_timestamp()))
		      AND ${actor})`;
	}
	return [
		{
			name: "tenant_isolation",
			sql: `CREATE POLICY tenant_isolation ON ${table} FOR SELECT USING (${eligible("either")})`,
		},
		{
			name: "peer_time_request",
			sql: `CREATE POLICY peer_time_request ON ${table} FOR INSERT WITH CHECK (status='pending' AND ${eligible("viewer")})`,
		},
		{
			name: "peer_time_decide",
			sql: `CREATE POLICY peer_time_decide ON ${table} FOR UPDATE USING (status='pending' AND ${eligible("owner")}) WITH CHECK (status='approved' AND ${eligible("owner")})`,
		},
		{
			name: "peer_time_revoke",
			sql: `CREATE POLICY peer_time_revoke ON ${table} FOR DELETE USING (${eligible("either")})`,
		},
	] as const;
}
