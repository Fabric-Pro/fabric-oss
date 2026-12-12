/**
 * Per-project pull-request review webhook.
 *
 * Endpoint: POST /api/webhooks/github/pull-request/{projectId}
 *
 * Point a repository's webhook here with the `pull_request` event and the
 * project's own webhook secret — the same secret the CI-results webhook uses,
 * managed in Settings ▸ Testing.
 *
 * Prefer this over the shared `/api/webhooks/github/pull-request` endpoint. The
 * shared one verifies a single deployment-wide secret that every customer admin
 * is told to configure, so a delivery signed with it does not identify a tenant;
 * this one is addressed to a project and verifies that project's own secret, so
 * a delivery can only ever reach the project it was sent to.
 *
 * The rate limit and the body cap mirror the CI-results webhook deliberately
 * and sit in front of the body read; see `pull-request-webhook-request.ts`.
 */

import { handleProjectPullRequestWebhook } from "@repo/api/modules/projects/procedures/pr-review/project-pull-request-webhook";
import { type NextRequest, NextResponse } from "next/server";
import { readPullRequestWebhook } from "../../../pull-request-webhook-request";

export async function POST(
	request: NextRequest,
	context: { params: Promise<{ projectId: string }> },
) {
	try {
		const { projectId } = await context.params;

		const eventName = request.headers.get("x-github-event") || "";
		const deliveryId = request.headers.get("x-github-delivery");
		const delivery = await readPullRequestWebhook(
			request,
			projectId,
			"pr-review-webhook",
			{
				provider: "GITHUB",
				eventType: eventName || "unknown",
				deliveryId,
			},
		);
		if (!delivery.ok) {
			return delivery.response;
		}

		const result = await handleProjectPullRequestWebhook({
			projectId,
			signatureHeader:
				request.headers.get("x-hub-signature-256") ||
				request.headers.get("x-fabric-qa-signature") ||
				"",
			eventName,
			deliveryId,
			rawBody: delivery.rawBody,
			payload: delivery.payload,
		});

		return NextResponse.json(
			{
				handled: result.handled,
				reason: result.reason ?? null,
				projects: result.projects ?? 0,
			},
			{ status: result.status },
		);
	} catch (error) {
		console.error("[GitHub PR Webhook] Error:", error);
		return NextResponse.json(
			{ error: "Internal server error" },
			{ status: 500 },
		);
	}
}

/** Some services probe with GET before they will save a webhook URL. */
export async function GET() {
	return NextResponse.json({
		status: "ok",
		service: "Fabric per-project pull-request review webhook",
	});
}
