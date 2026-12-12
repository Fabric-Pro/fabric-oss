/**
 * Per-project pull-request review webhook for Azure DevOps.
 *
 * Endpoint: POST /api/webhooks/azure-devops/pull-request/{projectId}
 *
 * Point two Azure DevOps service hook subscriptions (Web Hooks consumer) here:
 * "Pull request created" and "Pull request updated". Azure DevOps does not sign
 * deliveries, so the project's webhook secret (Settings ▸ Testing) is sent as
 * the Basic-auth password, or in the `X-Fabric-Webhook-Secret` header.
 *
 * The same front door as the GitHub endpoint: a per-project rate limit and a
 * body cap, both in front of the body read.
 */

import { handleAzureDevOpsPullRequestWebhook } from "@repo/api/modules/projects/procedures/pr-review/azure-devops-adapter";
import { type NextRequest, NextResponse } from "next/server";
import { readPullRequestWebhook } from "../../../pull-request-webhook-request";

export async function POST(
	request: NextRequest,
	context: { params: Promise<{ projectId: string }> },
) {
	try {
		const { projectId } = await context.params;

		const delivery = await readPullRequestWebhook(
			request,
			projectId,
			"ado-pr-review-webhook",
			// Azure DevOps names its event and delivery inside the body, which
			// a refused delivery has not had read (429, 413) or cannot be
			// parsed (400).
			{
				provider: "AZURE_DEVOPS",
				eventType: "unknown",
				deliveryId: null,
			},
		);
		if (!delivery.ok) {
			return delivery.response;
		}

		const result = await handleAzureDevOpsPullRequestWebhook({
			projectId,
			authorization: request.headers.get("authorization"),
			secretHeader: request.headers.get("x-fabric-webhook-secret"),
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
		console.error("[Azure DevOps PR Webhook] Error:", error);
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
		service: "Fabric per-project Azure DevOps pull-request review webhook",
	});
}
