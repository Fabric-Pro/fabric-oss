import { ORPCError } from "@orpc/server";
import {
	canManageCredential,
	getCredentialMetadata,
	readCredentialSecret,
	recordCredentialCheckIfGeneration,
} from "@repo/database";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { resolveCredentialActor, toClientCredential } from "../lib/context";
import { clientCredentialSchema } from "../lib/schemas";
import { checkCredentialWithProvider } from "../lib/verify-credential";

/**
 * Check a credential the caller manages against its provider now. A valid
 * answer makes it Active again, a rejection marks it as needing reauth, and
 * an unreachable provider or an unsupported kind leaves its status alone.
 */
export const verifyCredentialProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.ORG_INTEGRATIONS_READ, {
			requireOrganization: true,
		}),
	)
	.route({
		method: "POST",
		path: "/organizations/{organizationId}/credentials/{id}/verify",
		tags: ["Credentials"],
		summary: "Check a credential against its provider",
	})
	.input(z.object({ organizationId: z.string(), id: z.string() }))
	.output(
		z.object({
			outcome: z.enum([
				"valid",
				"rejected",
				"unreachable",
				"unsupported",
			]),
			message: z.string(),
			account: z.string().nullable(),
			credential: clientCredentialSchema,
		}),
	)
	.handler(async ({ context, input }) => {
		const actor = await resolveCredentialActor(
			input.organizationId,
			context.user.id,
		);
		const existing = await getCredentialMetadata({
			id: input.id,
			organizationId: input.organizationId,
		});
		// Not-found and not-yours look the same, as for update and delete.
		if (!existing || !canManageCredential(existing, actor)) {
			throw new ORPCError("NOT_FOUND", {
				message: "Credential not found",
			});
		}
		const stored = await readCredentialSecret({
			id: input.id,
			organizationId: input.organizationId,
		});
		if (!stored) {
			throw new ORPCError("NOT_FOUND", {
				message: "Credential not found",
			});
		}
		const check = await checkCredentialWithProvider(
			stored.credential,
			stored.secret,
		);
		if (check.outcome === "valid" || check.outcome === "rejected") {
			await recordCredentialCheckIfGeneration({
				id: input.id,
				organizationId: input.organizationId,
				generation: stored.credential.generation,
				outcome: check.outcome,
				lastError:
					check.outcome === "rejected" ? check.message : undefined,
			});
		}
		const fresh = await getCredentialMetadata({
			id: input.id,
			organizationId: input.organizationId,
		});
		return {
			outcome: check.outcome,
			message:
				check.outcome === "valid"
					? check.account
						? `Works. It acts as ${check.account}.`
						: "Works."
					: check.message,
			account: check.outcome === "valid" ? check.account : null,
			credential: toClientCredential(fresh ?? existing, actor),
		};
	});
