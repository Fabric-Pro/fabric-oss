import { Prisma } from "../../generated/client";

export const TRIM_CHARACTERS =
	"\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF";

/**
 * Parent alias p. Mirror readContextQualitySourceBody's UTF-8 rendering:
 * seven bytes between bundles, seven per page header and six between pages.
 * Count bytes before touching text. Never trim an oversized history on poll.
 */
export function contextReadState() {
	const bundles = Prisma.sql`
		FROM project_context_conversation_bundle b
		WHERE p.type = 'INTEGRATION' AND b."parentContextId" = p.id
		  AND b."projectId" = p."projectId" AND b."organizationId" = p."organizationId"
		  AND octet_length(b.content) > 0`;
	return Prisma.sql`
		CROSS JOIN LATERAL (
			SELECT count(*) AS bundles, max(b."createdAt") AS newest,
			       sum(octet_length(b.content)) + greatest(count(*) - 1, 0) * 7 AS bytes
			${bundles}
		) capture
		CROSS JOIN LATERAL (
			SELECT sum(octet_length(u.content)::bigint
			           + octet_length(coalesce(nullif(u."pageTitle", ''), u."pageUrl"))
			           + octet_length(u."pageUrl") + 7)
			       + greatest(count(*) - 1, 0) * 6 AS bytes
			FROM project_context_url_page u
			WHERE p.type = 'LINK' AND p."urlScope" = 'PATH_PREFIX' AND u."parentContextId" = p.id
			  AND u."projectId" = p."projectId" AND u."organizationId" = p."organizationId"
			  AND octet_length(u.content) > 0
		) crawl
		CROSS JOIN LATERAL (
			SELECT CASE
				WHEN p.type = 'LINK' AND p."urlScope" = 'PATH_PREFIX' THEN
					CASE WHEN crawl.bytes IS NULL THEN 'empty'
					     WHEN crawl.bytes > 98304 THEN 'too_large' ELSE 'crawl' END
				WHEN capture.bytes > 98304 THEN 'too_large'
				WHEN capture.bundles > 0 THEN
					CASE WHEN EXISTS (SELECT 1 ${bundles}
						AND length(btrim(b.content, ${TRIM_CHARACTERS})) > 0)
						THEN 'captured' ELSE 'empty' END
				WHEN octet_length(p.content) > 98304 THEN 'too_large'
				WHEN length(btrim(coalesce(p.content, ''), ${TRIM_CHARACTERS})) = 0 THEN 'empty'
				ELSE 'inline'
			END AS state
			OFFSET 0
		) body`;
}
