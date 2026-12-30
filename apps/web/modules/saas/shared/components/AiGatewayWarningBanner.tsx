"use client";

import { useIsGuestInOrg } from "@saas/organizations/hooks/use-is-guest-in-org";
import {
	useContextPath,
	useOrganizationContext,
} from "@saas/organizations/hooks/use-organization-context";
import {
	useChatgptPlanServesOwnWork,
	useChatgptPlanStatusKnown,
	useSharedChatgptPlanServesOwnWork,
} from "@saas/settings/components/chatgpt-plan/chatgpt-plan-status";
import { PERSONAL_AI_PROVIDERS_PATH } from "@saas/settings/lib/personal-ai-providers-path";
import { useTenantScopeResolved } from "@saas/shared/lib/use-tenant-scope-resolved";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { Alert, AlertDescription, AlertTitle } from "@ui/components/alert";
import { Button } from "@ui/components/button";
import {
	AlertTriangleIcon,
	KeyRoundIcon,
	SettingsIcon,
	XIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { CollapsedNotice, useNoticeDismissal } from "./ai-notice-dismissal";

/**
 * The query key this notice reads, exported so nothing has to hand-write it.
 *
 * The AI provider settings forms invalidate the `["aiConfigStatus"]` PREFIX
 * after every save, which is what makes configuring a provider clear this
 * notice without a reload — the organization id below is a suffix, so a
 * prefix invalidation reaches every scope at once.
 */
export function aiConfigStatusQueryKey(organizationId: string | null) {
	return ["aiConfigStatus", organizationId] as const;
}

/**
 * The notice shown when a user-facing AI operation has no provider to run on.
 *
 * Mounted in the app chrome (`AppWrapper`), so it appears on every page inside
 * an organization rather than only on the dashboard — it took over that slot
 * from the removed AI-credits banner (Fizzy #1875, R5). A tenant with no
 * configured provider is a tenant for whom nothing AI-shaped works, so the
 * dashboard was the wrong and only place to say so.
 *
 * Three things it must get right, because moving it here would otherwise break
 * all three:
 *
 * 1. A project guest holds no organization membership, so the organization-
 *    scoped status call 403s for them. The removed banner was handed an
 *    explicit null by the layout; this one takes no props, so it reads the
 *    server-seeded guest flag and asks nothing at all (R12 / AE6).
 * 2. Reading provider config is a viewer right; editing it is admin-only. A
 *    member who cannot edit is never handed the control to the organization's
 *    form, which would only render read-only for them; they get the control to
 *    their OWN provider page, which is the remedy the copy offers them and the
 *    one they can carry out alone (R12 / AE7).
 * 3. It reads `canResolveProvider`, not `isConfigured`. Only the former
 *    mirrors what the resolver does — see the status procedure (R11).
 */
export function AiGatewayWarningBanner() {
	const { organizationId, isOrgContext, isOrganizationAdmin } =
		useOrganizationContext();
	// The route says whether an organization is expected; the context says
	// whether it arrived. This notice is tenant-scoped, so both must agree
	// before it asks or speaks.
	const tenantScopeResolved = useTenantScopeResolved();
	const settingsPath = useContextPath("settings/ai-providers");
	// The member's own keys: the Personal tab of the same page (Fizzy #1875,
	// R12; #3082). Same organization base path, because it is reached from
	// inside the organization the member is working in — what makes the keys
	// theirs is the tab, not the URL prefix.
	const personalSettingsPath = useContextPath(PERSONAL_AI_PROVIDERS_PATH);
	// Server-seeded by the organization layout's guest provider, so this is
	// correct on the first render. The account layout mounts the chrome
	// WITHOUT that provider; this hook tolerates its absence and answers
	// false, which is right — a workspace of one's own has no host to be a
	// guest of.
	const isGuest = useIsGuestInOrg();
	// Cancelling this notice settles it for the tenant, across pages and
	// reloads. It collapses to a small marker rather than disappearing, so
	// the reader can still reach the explanation and the fix from anywhere.
	// The member's own chat, agents and generation run on their ChatGPT plan
	// here (Fizzy #2939); only what needs embeddings still lacks a provider.
	const ownWorkOnOwnPlan = useChatgptPlanServesOwnWork();
	// Or on a ChatGPT account the organization shares with members who have
	// no plan of their own (Fizzy #2770).
	const ownWorkOnSharedPlan = useSharedChatgptPlanServesOwnWork();
	const ownWorkOnPlan = ownWorkOnOwnPlan || ownWorkOnSharedPlan;
	// Which message applies depends on the plan, so wait until its status is
	// in for this organization: right after a switch the session — and so the
	// status — still describes the previous one (Fizzy #3082).
	const planStatusKnown = useChatgptPlanStatusKnown();
	const { dismissed, dismiss, restore } = useNoticeDismissal(
		`provider-required:${organizationId ?? "personal"}`,
	);

	// IMPORTANT: `organizationId` is passed explicitly (null in personal
	// context) to prevent the session fallback from leaking org data.
	const { data: configStatus, isLoading } = useQuery({
		queryKey: aiConfigStatusQueryKey(organizationId),
		queryFn: async () => {
			return await orpcClient.aiConfig.resolution.getStatus({
				organizationId,
			});
		},
		// The URL's organization must have resolved before anything tenant-scoped
		// is asked for. Null `organizationId` reads as personal to the
		// procedure, so asking too early — or after a failed lookup, which
		// leaves the same null with no loading flag raised — caches an answer
		// about the caller's own configuration under a key an organization page
		// then reads. Shared with the sibling capability banner, because this
		// layer has no reason to differ between them and drifted once when it
		// did.
		enabled: !isGuest && tenantScopeResolved,
	});

	// Stella owns provider setup in the composer, where a local model
	// may still be available. Keep the plan's document-search notice.
	const pathname = usePathname() ?? "";
	const inStella = pathname.endsWith("/agents/fabric-ai");
	// Source intake and reuse need no model. Leave setup within reach without
	// covering the project workspace or changing the user's saved preference.
	const projectWorkspace = /\/projects\/(?!new\/?$)[^/]+\/?$/.test(pathname);
	const [expandedAt, setExpandedAt] = useState<string | null>(null);
	if (inStella && !ownWorkOnPlan) {
		return null;
	}

	// A guest is never asked about, and never told about, an organization they
	// do not belong to. The call would 403, leaving `data` undefined — which,
	// read as "not configured", would pin this notice to every page they load
	// behind a control that redirects them straight back out.
	if (isGuest) {
		return null;
	}

	// The URL names an organization that has not resolved — still loading, or
	// looked up and failed. `organizationId` is null in both cases and the
	// procedure reads null as personal, so anything shown here would describe
	// the caller's own configuration on somebody's organization page.
	if (!tenantScopeResolved) {
		return null;
	}

	// Absent data means "we do not know", not "nothing is configured". A
	// failed status call must not put a permanent outage notice on every page.
	const canResolveProvider = configStatus?.canResolveProvider ?? true;
	// On a plan the notice is only about embeddings, so an embeddings-only
	// key — which `canResolveProvider` rightly ignores — already settles it.
	const embeddingsCovered =
		ownWorkOnPlan &&
		Boolean(
			configStatus?.resolvedEmbeddingProvider ??
				configStatus?.embeddingProvider,
		);

	if (
		isLoading ||
		!planStatusKnown ||
		canResolveProvider ||
		embeddingsCovered ||
		dismissed === undefined
	) {
		return null;
	}

	if (
		dismissed ||
		(projectWorkspace && !ownWorkOnPlan && expandedAt !== pathname)
	) {
		return (
			<CollapsedNotice
				label="Show AI setup reminder"
				onOpen={() => {
					setExpandedAt(pathname);
					if (dismissed) {
						restore();
					}
				}}
			/>
		);
	}

	// Outside an organization there is no admin above the caller, so the
	// configuration is theirs to change — the same shape as `useLimitToast`.
	const canConfigure = isOrgContext ? isOrganizationAdmin : true;

	// Neither message claims that scheduled or background work has stopped,
	// because it has not: indexing, embedding and tool ingestion keep their
	// own key resolution (R13). What stops is the user-facing half. Anthropic
	// left the enabling list because it serves no embedding models, so naming
	// it beside document generation overstated what such a key buys.
	const title = ownWorkOnPlan
		? "Document search needs an AI provider"
		: "AI provider required";
	const planLine = ownWorkOnOwnPlan
		? "Your chat, agents, and document generation run on your ChatGPT plan here."
		: "Your chat, agents, and document generation run on your organization's shared ChatGPT plan here.";
	const description =
		projectWorkspace && !ownWorkOnPlan
			? "You can add and reuse sources without an AI provider. Connect one for document generation, or check Stella for available local chat models."
			: ownWorkOnPlan
				? canConfigure
					? `${planLine} Document search needs embeddings, which only a provider key gives: add an OpenAI, Vercel AI Gateway, OpenRouter, or compatible key to use it.`
					: `${planLine} Document search needs embeddings, which only a provider key gives: an organization admin can add one, or you can add a personal key.`
				: canConfigure
					? "Add an OpenAI, Vercel AI Gateway, OpenRouter, or compatible provider key to use chat, agents, and document generation. Anthropic covers chat and agents, but not the embeddings document search needs."
					: "This organization has no AI provider configured, so chat, agents, and document generation are unavailable here. An organization admin can add one — or add a personal key to use these features yourself.";

	return (
		// Floating, not in flow: the chrome docks this beside its two siblings
		// in a fixed stack at the bottom-right of the content area, so the
		// page keeps its layout and the notice is still on screen wherever
		// the reader has scrolled. The stack's wrapper is pointer-transparent,
		// so this element re-enables pointer events for the card itself.
		<div className="pointer-events-auto w-full max-w-lg motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2">
			{/* Painted in the `--highlight` token as ink on an opaque card:
			 * a translucent tint would let the page show through a floating
			 * notice, and the ink token holds contrast in both themes. */}
			<Alert
				aria-label="AI setup reminder"
				className="flex w-full flex-col gap-3 border-highlight/40 bg-card text-highlight-ink shadow-lg"
			>
				{/* Text first, actions on their own row beneath. Side by side
				 * the controls squeezed the copy into a one-word column at
				 * this width. */}
				<div className="flex items-start gap-3">
					<AlertTriangleIcon
						className="mt-0.5 size-4 shrink-0 text-highlight"
						aria-hidden="true"
					/>
					<div className="min-w-0 flex-1">
						<AlertTitle>{title}</AlertTitle>
						<AlertDescription>{description}</AlertDescription>
					</div>
					<Button
						variant="ghost"
						size="icon"
						className="-mt-1.5 -mr-1.5 size-8 shrink-0"
						onClick={dismiss}
						aria-label="Dismiss AI setup reminder"
					>
						<XIcon className="size-4" />
					</Button>
				</div>
				<div className="flex flex-wrap items-center justify-end gap-2">
					{/* Each role gets the one control it can actually act on.
					 * R12 forbids sending anyone to a page they cannot change:
					 * the organization's provider page renders read-only for a
					 * member, so they are sent to their own provider page
					 * instead — the remedy the copy above offers them, which
					 * until now had no destination to point at. */}
					{canConfigure ? (
						<Button asChild size="sm" variant="outline">
							<Link href={settingsPath}>
								<SettingsIcon className="size-4" />
								Configure provider
							</Link>
						</Button>
					) : (
						<Button asChild size="sm" variant="outline">
							<Link href={personalSettingsPath}>
								<KeyRoundIcon className="size-4" />
								Add your own key
							</Link>
						</Button>
					)}
				</div>
			</Alert>
		</div>
	);
}
