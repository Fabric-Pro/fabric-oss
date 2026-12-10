/** The most entries search lists, counting Ask Genie and Search Roadmap. */
export const MAX_SEARCH_ENTRIES = 10;

/** A result row; a roadmap match names the project its work item is in. */
interface Countable {
	roadmapProjectId?: string;
}

/**
 * Keeps search to ten entries by listing fewer roadmap matches. Every other
 * entry stays, `extraEntries` (rows outside `groups`, such as Ask Genie)
 * included. When matches must be left out, the first ones in display order
 * stay, in the slots left after one is reserved for the action
 * `searchRoadmap` returns for the first match; the action closes that
 * match's group. Ten entries or fewer, or no action to offer, change
 * nothing. Nine or more other entries leave no match and only the action.
 */
export function limitRoadmapMatches<
	O extends Countable,
	G extends { id: string; options: O[] },
>(
	groups: readonly G[],
	extraEntries: number,
	searchRoadmap: (firstMatch: O) => O | null,
): readonly G[] {
	const matches = groups.flatMap(({ options }) =>
		options.filter(({ roadmapProjectId }) => roadmapProjectId),
	);
	const otherEntries =
		groups.reduce((count, { options }) => count + options.length, 0) -
		matches.length +
		extraEntries;
	const firstMatch = matches[0];
	if (!firstMatch || otherEntries + matches.length <= MAX_SEARCH_ENTRIES) {
		return groups;
	}
	const action = searchRoadmap(firstMatch);
	if (!action) {
		return groups;
	}
	let slots = Math.max(0, MAX_SEARCH_ENTRIES - 1 - otherEntries);
	return groups.map((group) => {
		const options = group.options.filter(({ roadmapProjectId }) => {
			if (!roadmapProjectId) {
				return true;
			}
			slots -= 1;
			return slots >= 0;
		});
		return {
			...group,
			options: group.options.includes(firstMatch)
				? [...options, action]
				: options,
		};
	});
}
