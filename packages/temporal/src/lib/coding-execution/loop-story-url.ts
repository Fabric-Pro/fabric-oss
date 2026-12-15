import { db } from "@repo/database";
import { getBaseUrl } from "@repo/utils";

/** The story's page in the Fabric app, or null when it can't be built. */
export async function storyUrlFor(
	organizationId: string,
	projectId: string,
	storyId: string,
): Promise<string | null> {
	try {
		const organization = await db.organization.findUnique({
			where: { id: organizationId },
			select: { slug: true },
		});
		if (!organization?.slug) {
			return null;
		}
		const url = new URL(
			`/app/${encodeURIComponent(organization.slug)}/projects/${encodeURIComponent(projectId)}`,
			getBaseUrl(),
		);
		// The project's Roadmap tab, focused on the story, as the app reads it.
		url.searchParams.set("tab", "stories");
		url.searchParams.set("storyId", storyId);
		return url.href;
	} catch {
		return null;
	}
}
