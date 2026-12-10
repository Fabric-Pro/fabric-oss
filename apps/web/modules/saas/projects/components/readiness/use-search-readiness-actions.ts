"use client";

import { CLI_ITEM_KEY } from "@repo/api/modules/projects/lib/readiness/thresholds";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	buildReadinessActionHref,
	dispatchReadinessItemAction,
	isCliActionAvailable,
	isReadinessCtaOpen,
	readinessDirectAction,
	readinessMessageKey,
} from "../../lib/readiness-actions";
import {
	projectReadinessQuery,
	type ReadinessItem,
} from "./ProjectReadinessProvider";

export interface SearchReadinessAction {
	id: string;
	title: string;
	keywords: string;
	subtitle: string;
	/** It opens a window, which takes focus from search. */
	opensWindow: boolean;
	run: () => void;
}

type OfferedReadiness = {
	enabled: boolean;
	canAct: boolean;
	items: readonly ReadinessItem[];
	cliConnection?: { viewerCanCreateKey: boolean };
};

/**
 * The checklist items whose call to action the readiness panel offers this
 * viewer now, by the panel's rules: an unlocked item that still has work to
 * point at, which the viewer may act on (Connect CLI on the organization
 * answer), and whose tab they can reach.
 */
export function offeredReadinessItems(
	readiness: OfferedReadiness | undefined,
	viewer: {
		organizationId: string | null | undefined;
		reachableTabIds: ReadonlySet<string>;
	},
): ReadinessItem[] {
	if (!readiness?.enabled) {
		return [];
	}
	const cliAvailable = isCliActionAvailable(readiness, viewer.organizationId);
	return readiness.items.filter(
		(item) =>
			item.isVisible &&
			isReadinessCtaOpen(item) &&
			(item.key === CLI_ITEM_KEY
				? cliAvailable
				: readiness.canAct &&
					(item.target.kind !== "tab" ||
						viewer.reachableTabIds.has(item.target.tab))),
	);
}

/**
 * The project readiness actions global search offers for the project it is
 * scoped to. Each one does what the checklist's own button does: it opens
 * the same page, editor or window, and completes nothing by itself.
 */
export function useSearchReadinessActions({
	projectId,
	projectBasePath,
	projectName,
	reachableTabIds,
	enabled,
}: {
	projectId: string | undefined;
	projectBasePath: string;
	projectName: string | undefined;
	reachableTabIds: ReadonlySet<string>;
	enabled: boolean;
}): { actions: SearchReadinessAction[]; isLoading: boolean } {
	const t = useTranslations("readiness");
	const tSearch = useTranslations("globalSearch");
	const router = useRouter();
	const pathname = usePathname();
	const { organizationId } = useOrganizationContext();
	const readiness = useQuery({
		...projectReadinessQuery(projectId ?? "", organizationId),
		enabled: enabled && Boolean(projectId),
		staleTime: 30_000,
	});
	if (!projectId) {
		return { actions: [], isLoading: false };
	}
	// Several items share one button ("Add context"): search lists it once,
	// found by any of their names.
	const listed = new Map<string, SearchReadinessAction>();
	for (const item of offeredReadinessItems(readiness.data, {
		organizationId,
		reachableTabIds,
	})) {
		const title = t(item.ctaLabelKey.replace(/^readiness\./, "") as never);
		const href = buildReadinessActionHref(
			projectBasePath,
			item.target,
			item.key,
		);
		const name = t(`items.${readinessMessageKey(item.key)}.name` as never);
		const identity = `${title}\n${href}`;
		const shared = listed.get(identity);
		if (shared) {
			shared.keywords = `${name}, ${shared.keywords}`;
			continue;
		}
		// Connect CLI opens over any page of the project, as the checklist's
		// own button does; only from outside the project does it go there.
		const staysOnPage =
			item.key === CLI_ITEM_KEY &&
			(pathname === projectBasePath ||
				pathname.startsWith(`${projectBasePath}/`));
		listed.set(identity, {
			id: `readiness:${item.key}`,
			title,
			keywords: `${name}, ${tSearch("readinessKeywords")}`,
			subtitle: [name, projectName].filter(Boolean).join(" · "),
			opensWindow: readinessDirectAction(item.key) !== null,
			run: () => {
				if (!staysOnPage) {
					router.push(href);
				}
				dispatchReadinessItemAction(projectId, item.target, item.key);
			},
		});
	}
	return { actions: [...listed.values()], isLoading: readiness.isLoading };
}
