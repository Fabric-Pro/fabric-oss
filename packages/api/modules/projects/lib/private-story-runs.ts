import { logger } from "@repo/logs";
import { projectRuntimeVisibility } from "../../coding-runs/lib/public-run";

type StoryRuns = {
	codingRuns?: { id: string; provider: string; providerMetadata: unknown }[];
};

/** Call after checking project access and before stripping the remote bindings.
 * Use the same server visibility as the inbox for every run in one board read. */
export async function privateStoryRuns(
	stories: (StoryRuns & { tasks?: StoryRuns[] })[],
	projectId: string,
	userId: string,
) {
	const runs = stories
		.flatMap((story) => [story, ...(story.tasks ?? [])])
		.flatMap((item) => item.codingRuns ?? [])
		.filter((run) => run.provider === "LOOP")
		.map(({ id, provider, providerMetadata }) => ({
			id,
			provider,
			providerMetadata,
			projectId,
		}));
	// An unavailable server directory must not make a project unreadable.
	// Suppress all Loop shortcuts until we can verify visibility again.
	const visible = await projectRuntimeVisibility(runs, userId).catch(
		() => null,
	);
	if (!visible) {
		logger.warn(
			"Could not check project run visibility. Withholding run links.",
		);
		return new Set(runs.map((run) => run.id));
	}
	const privateIds = new Set<string>();
	for (const { id, providerMetadata: metadata } of visible) {
		if (
			metadata &&
			typeof metadata === "object" &&
			"privateSession" in metadata &&
			metadata.privateSession === true
		) {
			privateIds.add(id);
		}
	}
	return privateIds;
}
