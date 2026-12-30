/** Organization membership is checked in the same query, including when a
 * worker resumes after sharing or membership was revoked. */
export function automationTemplateScope(
	organizationId: string | null | undefined,
	userId: string,
	access: "visible" | "owned" | "private" | "shared" = "visible",
) {
	if (!organizationId || !userId) {
		return { organizationId: { in: [] as string[] } };
	}
	const tenant = {
		organizationId,
		organization: { members: { some: { userId } } },
	};
	switch (access) {
		case "owned":
			return { ...tenant, userId };
		case "private":
			return { ...tenant, userId, isPublic: false };
		case "shared":
			return { ...tenant, isPublic: true };
		// Both alternatives are within the same mandatory organization predicate.
		case "visible":
			return { ...tenant, OR: [{ userId }, { isPublic: true }] };
	}
}
