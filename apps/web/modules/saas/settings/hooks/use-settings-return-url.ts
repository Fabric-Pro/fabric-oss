"use client";

import { withReturnTo } from "@saas/settings/lib/settings-return-url";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback } from "react";

/**
 * Hook that returns a helper to build settings URLs with the current page
 * as the `returnTo` destination.
 *
 * Usage in project components that link to settings pages:
 * ```tsx
 * const settingsHref = useSettingsReturnUrl();
 * <Link href={settingsHref("/app/settings/ai-providers")}>Configure</Link>
 * ```
 */
export function useSettingsReturnUrl(projectId?: string) {
	const pathname = usePathname();
	const searchParams = useSearchParams();

	// A new project's id only exists after autosave. Carry it on the
	// return link so setup can resume that draft without another create.
	const query = new URLSearchParams(searchParams.toString());
	if (projectId && pathname.endsWith("/projects/new")) {
		query.set("projectId", projectId);
	}
	const currentUrl = query.size ? `${pathname}?${query}` : pathname;

	return useCallback(
		(settingsHref: string) => withReturnTo(settingsHref, currentUrl),
		[currentUrl],
	);
}
