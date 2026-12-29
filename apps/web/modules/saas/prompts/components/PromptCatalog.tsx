"use client";

import {
	findPromptAgentTarget,
	listPromptActions,
	PROMPT_FEATURE_TYPE_OPTIONS,
	type PromptAction,
	type PromptFeatureTypeKey,
	promptActionId,
	promptDocumentTypeLabel,
	storyKindLabel,
} from "@repo/utils/prompt-action-catalog";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";

import { Input } from "@ui/components/input";
import { ChevronRightIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useOfferedPromptActions } from "../hooks/use-offered-prompt-actions";
import { ActionPromptList } from "./ActionPromptList";
import { LoadFailure } from "./LoadFailure";
import { TIER_LABEL } from "./PromptDefaultBadge";
import { SystemPromptEnforcementControl } from "./SystemPromptEnforcementControl";

/**
 * Browse prompts by the action they are for, rather than by their name.
 *
 * The old flow asked you to know which prompt drove which agent before you
 * could find it. This inverts that: pick the thing you are trying to do, and
 * see every prompt that could serve it and which one currently does.
 *
 * The action grid is static and comes from the shared catalog — it is derived
 * from what can actually be BOUND, so an action here is never a dead end. What
 * the server supplies is only which prompts are attached and which tier is in
 * force, since that is the part that varies per tenant.
 *
 * The grid is the actions this organization is offered: with the Proposal
 * artifact on, the legacy Proposal actions leave it (Fizzy #2946), and an
 * override saved at one is listed under "No longer listed" so it can still be
 * cleared.
 */

type CatalogEntry = {
	targetKey: string;
	documentType: string;
	storyKind: "FEATURE" | "BUG" | "INITIATIVE" | null;
	effectiveScope: "SYSTEM" | "ORG" | "USER" | null;
	prompts: Array<{
		bindingId?: string;
		bindingUpdatedAt?: Date | string;
		systemEnforced?: boolean;
		promptId: string;
		promptName: string;
		/** The prompt's own tier, beside the binding's `scope` below. */
		promptScope: "SYSTEM" | "ORG" | "USER";
		// Needed to switch to a variant: a binding points at a VERSION, and the
		// catalog payload has carried it all along.
		promptVersionId: string;
		scope: "SYSTEM" | "ORG" | "USER";
		/** Set when this ORG binding is narrowed to one project (PROJECT tier). */
		projectId: string | null;
		isDefault: boolean;
		isEffective: boolean;
	}>;
};

const ALL_ACTIONS = listPromptActions();

type RowAction = Pick<
	PromptAction,
	"id" | "label" | "targetKey" | "documentType" | "storyKind"
> & {
	/** Unlisted because the Proposal artifact supersedes it, not retired. */
	superseded?: boolean;
};

/**
 * Overrides saved against an action the catalog no longer lists.
 *
 * The action list is static, so a binding written at a slot that has since
 * been retired or moved — the Feature Clean Spec default used to be saved at
 * DRAFT before it moved to CLEAN_SPEC, where the runtime reads it — has no row
 * to clear it from. Live overrides remain reviewable. Platform administrators
 * also retain System rows for management, and everyone can see an enforced
 * System row after its last organization override has been cleared.
 *
 * The listed set is per render: an action the Proposal artifact supersedes is
 * listed while the gate is off and lands here while it is on, labelled from
 * the full catalog and marked so its row can say why.
 */
function unlistedOverrides(
	entries: Iterable<[string, CatalogEntry]>,
	listedIds: ReadonlySet<string>,
	isSuperseded: (targetKey: string, documentType: string) => boolean,
	canManageSystemEnforcement: boolean,
) {
	const rows: RowAction[] = [];
	for (const [id, entry] of entries) {
		const system = entry.prompts.find(
			(p) => p.scope === "SYSTEM" && p.isDefault,
		);
		const hasOverride = entry.prompts.some(
			(p) => p.scope !== "SYSTEM" && p.isDefault,
		);
		if (
			listedIds.has(id) ||
			(!hasOverride &&
				!system?.systemEnforced &&
				!(canManageSystemEnforcement && system))
		) {
			continue;
		}
		const label = storyKindLabel(entry.storyKind);
		const kind = label ? ` (${label})` : "";
		rows.push({
			id,
			targetKey: entry.targetKey,
			documentType: entry.documentType,
			storyKind: entry.storyKind,
			label:
				ALL_ACTIONS.find((a) => a.id === id)?.label ??
				`${findPromptAgentTarget(entry.targetKey)?.label ?? entry.targetKey} — ${promptDocumentTypeLabel(entry.documentType)}${kind}`,
			superseded: isSuperseded(entry.targetKey, entry.documentType),
		});
	}
	return rows;
}

export function PromptCatalog() {
	const { organizationId, basePath } = useOrganizationContext();
	const offered = useOfferedPromptActions();
	const tSuperseded = useTranslations(
		"projects.proposalArtifact.supersededAction",
	);
	const searchParams = useSearchParams();
	// FR14: arriving from a prompt selector. `prompt` highlights every action
	// that prompt serves — a prompt bound to several actions has no single
	// "entry" to land on, so landing on all of them is the honest answer.
	// `action` is the narrower link used by the "Also used for" references.
	const focusPromptId = searchParams.get("prompt");
	const focusActionId = searchParams.get("action");
	const [search, setSearch] = useState("");
	const [openFeatureType, setOpenFeatureType] =
		useState<PromptFeatureTypeKey | null>(null);

	const { data, isPending, error, refetch } = useQuery({
		queryKey: ["prompt-catalog", organizationId],
		queryFn: async () =>
			await orpcClient.prompts.catalog.list({
				organizationId: organizationId ?? null,
			}),
	});

	const bindingsByAction = useMemo(() => {
		const map = new Map<string, CatalogEntry>();
		for (const entry of (data?.entries ?? []) as CatalogEntry[]) {
			map.set(
				promptActionId(
					entry.targetKey,
					entry.documentType,
					entry.storyKind,
				),
				entry,
			);
		}
		return map;
	}, [data]);

	// FR20: which OTHER actions each prompt serves. Built from the same catalog
	// payload rather than a second request, because the answer is already in it.
	const actionsByPrompt = useMemo(() => {
		const map = new Map<string, string[]>();
		for (const [actionId, entry] of bindingsByAction) {
			for (const p of entry.prompts) {
				const list = map.get(p.promptId) ?? [];
				list.push(actionId);
				map.set(p.promptId, list);
			}
		}
		return map;
	}, [bindingsByAction]);

	/** Action ids to draw attention to, from a deep link. */
	const focusedActionIds = useMemo(() => {
		if (focusActionId) {
			return new Set([focusActionId]);
		}
		if (focusPromptId) {
			return new Set(actionsByPrompt.get(focusPromptId) ?? []);
		}
		return new Set<string>();
	}, [focusActionId, focusPromptId, actionsByPrompt]);

	// FR13: searching by the action's name must work without first knowing
	// which feature type it sits under, so the filter runs across the whole
	// grid and the tier groups collapse to whatever matched.
	const query = search.trim().toLowerCase();
	const matching = useMemo(
		() =>
			query
				? offered.actions.filter(
						(a) =>
							a.label.toLowerCase().includes(query) ||
							a.agentLabel.toLowerCase().includes(query) ||
							a.targetKey.toLowerCase().includes(query) ||
							bindingsByAction
								.get(a.id)
								?.prompts.some(
									(p) =>
										p.isEffective &&
										p.promptName
											.toLowerCase()
											.includes(query),
								),
					)
				: offered.actions,
		[query, offered.actions, bindingsByAction],
	);

	const unlisted = useMemo(
		() =>
			unlistedOverrides(
				bindingsByAction,
				offered.actionIds,
				offered.isSuperseded,
				data?.canManageSystemEnforcement === true,
			).filter((a) => !query || a.label.toLowerCase().includes(query)),
		[bindingsByAction, query, offered, data?.canManageSystemEnforcement],
	);

	const byFeatureType = useMemo(() => {
		const map = new Map<PromptFeatureTypeKey, PromptAction[]>();
		for (const action of matching) {
			const list = map.get(action.featureType) ?? [];
			list.push(action);
			map.set(action.featureType, list);
		}
		return map;
	}, [matching]);

	// A failed catalog read leaves every action's `entry` undefined, which
	// would otherwise render as "No prompt bound — uses the built-in default"
	// on all sixty-odd rows — the same fabricated picture the governance
	// dashboard used to show for the same failure. A failed background refetch
	// keeps the catalog it already loaded.
	if (error && !data) {
		return (
			<LoadFailure
				message="Could not load the prompt catalog."
				onRetry={() => refetch()}
			/>
		);
	}

	return (
		<div className="@container/actions" aria-busy={isPending}>
			{isPending && <output className="sr-only">Loading prompts…</output>}
			<div className="relative mb-4 max-w-md">
				<SearchIcon className="-translate-y-1/2 absolute top-1/2 left-3 size-4 text-muted-foreground" />
				<Input
					value={search}
					onChange={(e) => setSearch(e.target.value)}
					placeholder="Search actions or active prompts"
					className="pl-9"
					aria-label="Search prompt actions"
				/>
			</div>

			{query && matching.length === 0 && unlisted.length === 0 && (
				<p className="text-muted-foreground text-sm">
					No action matches “{search}”.
				</p>
			)}

			{PROMPT_FEATURE_TYPE_OPTIONS.map((featureType) => {
				const actions = byFeatureType.get(featureType.key) ?? [];
				if (actions.length === 0) {
					return null;
				}

				// A search narrows the grid enough that collapsing would only
				// hide the answer the user just asked for. A deep link is the
				// same situation: arriving at a collapsed page shows nothing of
				// what the link promised.
				const holdsFocus = actions.some((a) =>
					focusedActionIds.has(a.id),
				);
				const expanded =
					Boolean(query) ||
					holdsFocus ||
					openFeatureType === featureType.key;

				return (
					<section
						key={featureType.key}
						className="border-border border-b first-of-type:border-t"
					>
						{/* A plain disclosure row. The marketing editorial label
						    (uppercase, wide tracking, red bar) belongs to section
						    eyebrows, not to a list of collapsible groups, where
						    seven of them in a column read as shouting. */}
						<button
							type="button"
							onClick={() =>
								setOpenFeatureType(
									expanded && !query ? null : featureType.key,
								)
							}
							aria-expanded={expanded}
							className="flex min-h-11 w-full items-center gap-2 px-2 py-2 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
						>
							<ChevronRightIcon
								className={`size-4 shrink-0 text-muted-foreground transition-transform ${
									expanded ? "rotate-90" : ""
								}`}
							/>
							<span className="font-medium text-foreground text-sm">
								{featureType.label}
							</span>
							<span className="ml-auto text-muted-foreground text-xs tabular-nums">
								{actions.length}
							</span>
						</button>

						{expanded && (
							<>
								<div
									aria-hidden="true"
									className="hidden grid-cols-[minmax(0,2fr)_minmax(0,3fr)_8rem] gap-4 border-border border-y bg-muted/40 px-3 py-2 font-medium text-muted-foreground text-xs @min-[43rem]/actions:grid"
								>
									<span>Action</span>
									<span>Active prompt</span>
									<span className="text-right">Default</span>
								</div>
								<ul className="divide-y divide-border">
									{actions.map((action) => (
										<li key={action.id}>
											<ActionRow
												canManageSystemEnforcement={
													data?.canManageSystemEnforcement ===
													true
												}
												action={action}
												entry={bindingsByAction.get(
													action.id,
												)}
												basePath={basePath}
												isLoading={isPending}
												isFocused={focusedActionIds.has(
													action.id,
												)}
												actionsByPrompt={
													actionsByPrompt
												}
												onChanged={() => {
													void refetch();
												}}
											/>
										</li>
									))}
								</ul>
							</>
						)}
					</section>
				);
			})}

			{unlisted.length > 0 && (
				// Labelled like the feature-type groups above, not as a heading:
				// the global h2 rule would render it larger than its siblings.
				<section
					aria-labelledby="unlisted-overrides-label"
					className="space-y-3"
				>
					<p
						id="unlisted-overrides-label"
						className="font-medium text-foreground text-sm"
					>
						No longer listed
					</p>
					<p className="text-muted-foreground text-sm">
						Actions Fabric no longer lists here. Review existing
						defaults and clear overrides that no longer apply.
					</p>
					<ul className="divide-y divide-border">
						{unlisted.map((action) => (
							<li key={action.id}>
								<ActionRow
									canManageSystemEnforcement={
										data?.canManageSystemEnforcement ===
										true
									}
									action={action}
									entry={bindingsByAction.get(action.id)}
									basePath={basePath}
									isLoading={isPending}
									isFocused={focusedActionIds.has(action.id)}
									actionsByPrompt={actionsByPrompt}
									onChanged={() => {
										void refetch();
									}}
									allowSwitching={false}
									note={
										action.superseded
											? tSuperseded("actionNote")
											: undefined
									}
								/>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}

function ActionRow({
	canManageSystemEnforcement,
	action,
	entry,
	basePath,
	isLoading: isPending,
	isFocused,
	actionsByPrompt,
	onChanged,
	allowSwitching = true,
	note,
}: {
	canManageSystemEnforcement: boolean;
	action: RowAction;
	entry?: CatalogEntry;
	basePath: string;
	isLoading: boolean;
	isFocused: boolean;
	actionsByPrompt: Map<string, string[]>;
	onChanged: () => void;
	allowSwitching?: boolean;
	/** Why an unlisted row is unlisted, when it is not simply retired. */
	note?: string;
}) {
	const effective = entry?.prompts.find((p) => p.isEffective);
	const system = entry?.prompts.find(
		(p) => p.scope === "SYSTEM" && p.isDefault,
	);
	const others = (entry?.prompts.length ?? 0) - (effective ? 1 : 0);
	const showDefaultDetails =
		allowSwitching && effective?.scope === "ORG" && !effective.projectId;
	const ref = useRef<HTMLElement>(null);
	// FR9/FR10: Tier 3. Collapsed by default so a catalog of sixty actions
	// stays scannable, and opened automatically when a deep link points here —
	// the FR8 notification lands on this row expressly so the reader can switch.
	// An unlisted row is shown only so its override can be cleared, so it
	// starts open on that control.
	const [expanded, setExpanded] = useState(!allowSwitching);

	// A deep link that lands above or below the fold has not really arrived —
	// and one that only scrolls has arrived for sighted mouse users alone.
	// Moving focus to the row carries the arrival to keyboard and screen-reader
	// users too: the next Tab continues from the action the link promised, and
	// the row's accessible name is announced on landing.
	useEffect(() => {
		if (isFocused && ref.current) {
			ref.current.scrollIntoView({ block: "center" });
			ref.current.focus({ preventScroll: true });
			setExpanded(true);
		}
	}, [isFocused]);

	// FR20: the same prompt bound to several actions. Editing it there changes
	// it here, so the cross-reference belongs next to the prompt, not hidden.
	const alsoUsedFor = effective
		? (actionsByPrompt.get(effective.promptId) ?? []).filter(
				(id) => id !== action.id,
			)
		: [];

	return (
		// tabIndex -1 so the deep-link effect can move focus here without
		// inserting the row into the tab order for everyone else.
		<article
			ref={ref}
			data-action-id={action.id}
			tabIndex={-1}
			aria-label={
				isFocused ? `${action.label} — from your link` : undefined
			}
			className="scroll-mt-4 focus-visible:ring-2 focus-visible:ring-ring"
		>
			<div
				className={`grid min-w-0 grid-cols-1 items-center gap-1 px-3 py-3 hover:bg-accent/30 @min-[43rem]/actions:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_8rem] @min-[43rem]/actions:gap-x-4 ${
					isFocused ? "ring-2 ring-primary" : ""
				}`}
			>
				<div className="min-w-0">
					<p className="break-words font-medium text-sm">
						{!allowSwitching
							? action.label
							: action.label.replace(
									/^Project Document Generator — /,
									"",
								)}
					</p>
					{note && (
						<p
							data-testid="catalog-superseded-note"
							className="text-muted-foreground text-xs"
						>
							{note}
						</p>
					)}
				</div>
				<div className="min-w-0">
					{isPending ? (
						<div
							className="h-3 w-2/3 rounded bg-muted"
							aria-hidden="true"
						/>
					) : effective ? (
						<p className="break-words text-muted-foreground text-sm">
							<Link
								href={`${basePath}/prompts/${effective.promptId}`}
								className="underline-offset-4 hover:text-foreground hover:underline focus-visible:underline"
							>
								{effective.promptName}
							</Link>
							{(others > 0 || showDefaultDetails) && (
								<button
									type="button"
									onClick={() => setExpanded((v) => !v)}
									aria-expanded={expanded}
									className="ml-1 text-xs underline underline-offset-2 hover:text-foreground"
								>
									{" · "}
									{others > 0
										? `${others} other${others === 1 ? "" : "s"} available`
										: "View default"}
								</button>
							)}
						</p>
					) : null}

					{alsoUsedFor.length > 0 && (
						<p className="mt-1 text-muted-foreground text-xs">
							Also used for:{" "}
							{alsoUsedFor.map((id, i) => (
								<span key={id}>
									{i > 0 && ", "}
									<Link
										href={`${basePath}/prompts/catalog?action=${encodeURIComponent(id)}`}
										className="underline underline-offset-2 hover:text-foreground"
									>
										{ALL_ACTIONS.find((a) => a.id === id)
											?.label ?? id}
									</Link>
								</span>
							))}
						</p>
					)}

					{!isPending && !effective && (
						// Not an error state: plenty of actions ship with no bound
						// prompt and fall back to the agent's in-code text.
						<p className="text-muted-foreground text-xs">
							No prompt bound — uses the built-in default
						</p>
					)}
				</div>

				<div className="text-muted-foreground text-xs @min-[43rem]/actions:text-right">
					{!isPending && effective && (
						<span>
							<span className="sr-only">Default · </span>
							{
								TIER_LABEL[
									effective.projectId
										? "PROJECT"
										: (entry?.effectiveScope ??
											effective.scope)
								]
							}
						</span>
					)}
				</div>
				{system?.bindingId &&
					system.bindingUpdatedAt &&
					(system.systemEnforced || canManageSystemEnforcement) && (
						<div className="col-span-full flex @min-[43rem]/actions:justify-end">
							<SystemPromptEnforcementControl
								actionLabel={action.label}
								binding={{
									bindingId: system.bindingId,
									bindingUpdatedAt: system.bindingUpdatedAt,
									promptVersionId: system.promptVersionId,
									systemEnforced:
										system.systemEnforced === true,
								}}
								canManage={canManageSystemEnforcement}
								onChanged={onChanged}
							/>
						</div>
					)}

				{/* FR9/FR10: every prompt bound to this action, and a way to
				    switch to one of them. */}
				{expanded && !isPending && (
					<div className="col-span-full min-w-0 pt-2">
						<ActionPromptList
							targetKey={action.targetKey}
							documentType={action.documentType}
							storyKind={action.storyKind}
							prompts={entry?.prompts ?? []}
							basePath={basePath}
							onChanged={onChanged}
							allowSwitching={allowSwitching}
						/>
					</div>
				)}
			</div>
		</article>
	);
}
