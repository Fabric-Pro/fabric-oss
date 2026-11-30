import { enterAiInteractiveContext } from "@repo/ai/lib/chatgpt-plan/interactive-context";
import {
	crossProjectDraftInputSchema,
	crossProjectDraftPageSchema,
	crossProjectDraftRefusal,
	generateCrossProjectDraftCommand,
	listCrossProjectDraftSources,
} from "@repo/api/modules/agents/lib/cross-project-draft";
import { auth } from "@repo/auth";
import { z } from "zod";

const organizationIdSchema = z.string().trim().min(1).max(200);
const selectionSchema = crossProjectDraftInputSchema.extend({
	organizationId: organizationIdSchema,
});
const catalogSchema = crossProjectDraftPageSchema.extend({
	organizationId: organizationIdSchema,
});

function json(body: object, status = 200) {
	return Response.json(body, {
		status,
		headers: { "Cache-Control": "private, no-store" },
	});
}

function failure(error: unknown) {
	const refusal = crossProjectDraftRefusal(error);
	return json({ error: refusal.message, code: refusal.code }, refusal.status);
}

export async function GET(request: Request) {
	try {
		const session = await auth.api.getSession({ headers: request.headers });
		if (!session?.user) {
			return json({ error: "Unauthorized" }, 401);
		}
		const parsed = catalogSchema.safeParse(
			Object.fromEntries(new URL(request.url).searchParams),
		);
		if (!parsed.success) {
			return json(
				{ error: "Select an organization to load project context." },
				400,
			);
		}
		const { organizationId, ...page } = parsed.data;
		return json(
			await listCrossProjectDraftSources(
				{ userId: session.user.id, organizationId },
				page,
			),
		);
	} catch (error) {
		return failure(error);
	}
}

export async function POST(request: Request) {
	try {
		const session = await auth.api.getSession({ headers: request.headers });
		if (!session?.user) {
			return json({ error: "Unauthorized" }, 401);
		}
		const contentType = request.headers
			.get("content-type")
			?.split(";")[0]
			?.trim()
			.toLowerCase();
		if (contentType !== "application/json") {
			return json(
				{ error: "Send the request as application/json." },
				415,
			);
		}
		const body: unknown = await request.json().catch(() => null);
		const parsed = selectionSchema.safeParse(body);
		if (!parsed.success) {
			return json(
				{
					error: "Select two to six distinct projects in one organization and enter a prompt.",
				},
				400,
			);
		}
		const { organizationId, ...input } = parsed.data;
		enterAiInteractiveContext({
			userId: session.user.id,
			impersonated: Boolean(session.session.impersonatedBy),
		});
		return json(
			await generateCrossProjectDraftCommand(
				{ userId: session.user.id, organizationId },
				input,
				{ browserRequest: true, abortSignal: request.signal },
			),
		);
	} catch (error) {
		return failure(error);
	}
}

export const runtime = "nodejs";
