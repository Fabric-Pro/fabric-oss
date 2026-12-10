"use client";

import { useEffect } from "react";
import { ROADMAP_AI_SEARCH_PARAM } from "../../lib/stories/routes";
import { useConsumeSearchParam } from "./use-consume-search-param";

/**
 * Opens the roadmap AI search on the query a `?aiSearch=<query>` link
 * carries, such as global search's Search Roadmap result, once per link.
 */
export function useRoadmapAiSearchDeepLink(open: (query: string) => void) {
	const deepLink = useConsumeSearchParam(ROADMAP_AI_SEARCH_PARAM);
	useEffect(() => {
		if (deepLink) {
			open(deepLink.value);
		}
	}, [deepLink, open]);
}
