import { z } from "zod";
import {
	getOrganizationIdFromContext,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { resolveProjectPrototypeStyle } from "../lib/project-prototype-style";
import { assertPrototypeProjectAccess } from "../lib/prototype-access";

/** The style a new prototype of this project would use, for the dialog to show before generating. */
export const resolvePrototypeStyleProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "GET",
		path: "/projects/{projectId}/prototypes/style",
		tags: ["Prototypes"],
		summary: "Resolve the style a new prototype would use",
	})
	.input(z.object({ projectId: z.string() }))
	.handler(async ({ input, context }) => {
		await assertPrototypeProjectAccess({
			organizationId: getOrganizationIdFromContext(context.tenantContext),
			userId: context.user.id,
			projectId: input.projectId,
		});
		return await resolveProjectPrototypeStyle(input.projectId);
	});
