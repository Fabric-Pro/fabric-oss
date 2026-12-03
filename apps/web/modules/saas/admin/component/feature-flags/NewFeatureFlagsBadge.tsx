"use client";

import { useSession } from "@saas/auth/hooks/use-session";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import type { ReactNode } from "react";

/**
 * Count of feature flags an upgrade added that are still off and unreviewed,
 * layered on the Admin navigation entry. Platform admins only, matching the
 * admin page's own gate; renders no badge when the count is zero or the read
 * fails.
 */
export function NewFeatureFlagsBadge({
	children,
}: {
	children: (badge: ReactNode | null, badgeLabel?: string) => ReactNode;
}) {
	const { user } = useSession();
	const { data } = useQuery({
		...orpc.admin.featureFlags.newDisabled.queryOptions({ input: {} }),
		enabled: user?.role === "admin",
		retry: false,
	});
	const count = data?.flags.length ?? 0;
	if (count === 0) {
		return children(null);
	}
	const badge = (
		<Badge
			variant="default"
			aria-hidden="true"
			className="pointer-events-none h-4 min-w-4 rounded-full px-1 text-[10px] leading-none tabular-nums"
		>
			{count}
		</Badge>
	);
	return children(
		badge,
		`${count} new feature ${count === 1 ? "flag" : "flags"} to review`,
	);
}
