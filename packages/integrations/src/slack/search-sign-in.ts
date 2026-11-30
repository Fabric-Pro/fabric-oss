import { db } from "@repo/database";
import { readSlackConnectionIdentity } from "./connection-identity";

/** Read the searcher's account grant without probing Slack with a bot token. */
export async function getOwnSlackSearchSignIn(
	userId: string,
	organizationId: string,
): Promise<{ token: string; teamId?: string } | null> {
	try {
		const integration = await db.workflowIntegration.findFirst({
			where: {
				userId,
				organizationId,
				provider: "SLACK",
				workflowId: null,
				isActive: true,
				NOT: { name: "SLACK_OAUTH_APP" },
			},
			select: {
				id: true,
				userId: true,
				organizationId: true,
				credentials: true,
			},
			orderBy: { createdAt: "desc" },
		});
		if (!integration) {
			return null;
		}
		const identity = await readSlackConnectionIdentity(integration, false);
		const token = identity.userAccessToken?.trim();
		return token ? { token, teamId: identity.teamId } : null;
	} catch {
		return null;
	}
}
