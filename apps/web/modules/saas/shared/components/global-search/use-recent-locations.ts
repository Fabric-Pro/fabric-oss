import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import {
	projectIdForPath,
	type SearchDestination,
	storyIdForPath,
} from "./search-destination";

const MAX_RECENT = 8;

type RecentVisit =
	| { kind: "page"; href: string; destination: SearchDestination }
	| { kind: "project"; href: string; id: string }
	| { kind: "story"; href: string; id: string };

function classify(
	href: string,
	basePath: string,
	reachable: ReadonlyMap<string, SearchDestination>,
): RecentVisit | undefined {
	const destination = reachable.get(href);
	if (destination) {
		return { kind: "page", href, destination };
	}
	const path = href.split("?")[0] ?? href;
	const storyId = storyIdForPath(path, basePath);
	if (storyId) {
		return { kind: "story", href, id: storyId };
	}
	const projectId = projectIdForPath(path, basePath);
	return projectId && path === `${basePath}/projects/${projectId}`
		? { kind: "project", href, id: projectId }
		: undefined;
}

/**
 * Turns visited hrefs, newest first, into recent locations the caller can
 * still open. Pages resolve against the destinations search offers now;
 * projects and work items are checked by the server on every open.
 */
export function useRecentLocations({
	hrefs,
	basePath,
	organizationId,
	enabled,
	reachable,
}: {
	hrefs: readonly string[];
	basePath: string;
	organizationId: string | null | undefined;
	enabled: boolean;
	reachable: ReadonlyMap<string, SearchDestination>;
}): SearchDestination[] {
	const visits = hrefs.flatMap(
		(href) => classify(href, basePath, reachable) ?? [],
	);
	const idsOf = (kind: "project" | "story") => [
		...new Set(
			visits.flatMap((visit) => (visit.kind === kind ? [visit.id] : [])),
		),
	];
	const projectIds = idsOf("project");
	const storyIds = idsOf("story");
	const lookup = useQuery(
		orpc.projects.resolveRecentSearchLocations.queryOptions({
			input: { organizationId, projectIds, storyIds },
			enabled:
				enabled &&
				Boolean(organizationId) &&
				projectIds.length + storyIds.length > 0,
			retry: false,
			gcTime: 0,
		}),
	);
	const projects = new Map(
		(lookup.data?.projects ?? []).map((project) => [project.id, project]),
	);
	const stories = new Map(
		(lookup.data?.stories ?? []).map((story) => [story.id, story]),
	);
	const seen = new Set<string>();
	return visits
		.flatMap((visit): SearchDestination[] => {
			const key =
				visit.kind === "page"
					? visit.href
					: `${visit.kind}:${visit.id}`;
			if (seen.has(key)) {
				return [];
			}
			seen.add(key);
			switch (visit.kind) {
				case "page":
					return [visit.destination];
				case "project": {
					const project = projects.get(visit.id);
					return project
						? [{ title: project.name, href: visit.href }]
						: [];
				}
				case "story": {
					const story = stories.get(visit.id);
					return story
						? [
								{
									title: story.title,
									href: visit.href,
									scopeName: [
										story.identifier,
										story.projectName,
									]
										.filter(Boolean)
										.join(" · "),
								},
							]
						: [];
				}
				default: {
					const exhaustive: never = visit;
					return exhaustive;
				}
			}
		})
		.slice(0, MAX_RECENT);
}
