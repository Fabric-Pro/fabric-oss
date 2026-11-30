"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Skeleton } from "@ui/components/skeleton";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useOfferedPromptActions } from "../hooks/use-offered-prompt-actions";

type Row = {
	targetKey: string;
	documentType: string;
	storyKind: "BUG" | "FEATURE" | "INITIATIVE" | null;
	actionLabel: string;
	promptId: string;
	promptName: string;
	promptVersionId: string;
	updatedAt: string | Date;
};

/**
 * "My Overrides" (Fizzy #2068 F8): every personal default the signed-in user
 * holds, across all actions, with a way to hand each one back.
 *
 * Personal defaults follow the user across organizations, so this list is the
 * same whatever context it is opened in. Clearing is the catalog's own
 * soft-clear: the binding stays available and can be put back from the
 * action's entry, so the confirm says "hand back", not "delete".
 *
 * A personal default at an action the Proposal artifact supersedes does not
 * run for a Proposal in this organization (Fizzy #2946). It is still listed,
 * says so, and can still be handed back: it follows its owner, and runs again
 * in any organization with the gate off.
 */
export function MyOverridesList({ basePath }: { basePath: string }) {
	const { confirm } = useConfirmationAlert();
	const queryClient = useQueryClient();
	const {
		organizationId,
		organizationName,
		userRole,
		loaded,
		isResolvingOrganization,
	} = useOrganizationContext();
	const isOrganizationAdmin = userRole === "owner" || userRole === "admin";
	const { isSuperseded } = useOfferedPromptActions();
	const tSuperseded = useTranslations(
		"projects.proposalArtifact.supersededAction",
	);

	const myOverrides = orpc.prompts.bindings.listMine.queryOptions({
		input: {},
	});
	const query = useQuery(myOverrides);

	const clear = useMutation({
		mutationFn: async (row: Row) =>
			orpcClient.prompts.bindings.clear({
				targetType: "AGENT",
				targetKey: row.targetKey,
				documentType: row.documentType,
				storyKind: row.storyKind,
				scope: "USER",
				organizationId: null,
			}),
		onSuccess: () => {
			toast.success("Override cleared — the tier beneath now applies");
			queryClient.invalidateQueries({ queryKey: myOverrides.queryKey });
		},
		onError: (error) => {
			toast.error("Could not clear the override", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const clearAll = useMutation({
		mutationFn: (input: {
			organizationId: string;
			confirmOrganization: boolean;
		}) => orpcClient.prompts.bindings.clearAll(input),
		onSuccess: async ({ personalCleared, organizationCleared }) => {
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: myOverrides.queryKey,
				}),
				queryClient.invalidateQueries({ queryKey: ["prompt-catalog"] }),
				queryClient.invalidateQueries({
					queryKey: ["prompt-bound-actions"],
				}),
				queryClient.invalidateQueries({
					queryKey: orpc.prompts.list.key(),
				}),
			]);
			if (personalCleared + organizationCleared > 0) {
				toast.success("Prompt overrides cleared");
			} else {
				toast.info("There are no active overrides to clear");
			}
		},
		onError: (error) => {
			toast.error("Could not clear prompt overrides", {
				description: error.message,
			});
		},
	});

	const confirmClearAll = () => {
		if (!organizationId) {
			return;
		}
		confirm({
			title: "Clear all overrides?",
			message: isOrganizationAdmin
				? `This clears organization defaults for ${organizationName ?? "this organization"} and your personal defaults across all organizations. Saved prompts and project defaults stay available.`
				: "This clears your personal defaults across all organizations. Your saved prompts stay available.",
			confirmLabel: "Clear all overrides",
			destructive: true,
			onConfirm: async () => {
				await clearAll.mutateAsync({
					organizationId,
					confirmOrganization: isOrganizationAdmin,
				});
			},
		});
	};

	const handBack = (row: Row) => {
		confirm({
			title: `Hand back ${row.actionLabel}?`,
			message: `${row.promptName} stops being your default for this action; the organization or System default applies again. The override stays available here and you can put it back.`,
			confirmLabel: "Hand back",
			onConfirm: () => {
				clear.mutate(row);
			},
		});
	};

	if (query.isLoading) {
		return (
			<div className="space-y-2">
				<Skeleton className="h-12 w-full" />
				<Skeleton className="h-12 w-full" />
				<Skeleton className="h-12 w-full" />
			</div>
		);
	}

	if (query.isError) {
		return (
			<p className="text-destructive text-sm">
				Could not load your overrides. Try refreshing the page.
			</p>
		);
	}

	const rows: Row[] = query.data ?? [];
	const busy = clear.isPending || clearAll.isPending;
	const clearAllButton = (
		<Button
			variant="outline"
			size="sm"
			disabled={
				!loaded || isResolvingOrganization || !organizationId || busy
			}
			aria-busy={clearAll.isPending}
			onClick={confirmClearAll}
		>
			Clear all overrides
		</Button>
	);

	if (rows.length === 0) {
		return (
			<div className="space-y-3">
				{clearAllButton}
				<p className="text-muted-foreground text-sm">
					No personal overrides. Set one from any action in the{" "}
					<Link
						href={`${basePath}/prompts/catalog`}
						className="underline"
					>
						catalog
					</Link>
					.
				</p>
			</div>
		);
	}

	return (
		<div className="space-y-3">
			{clearAllButton}
			<ul
				className="divide-y rounded-md border"
				aria-label="My personal default overrides"
			>
				{rows.map((row) => (
					<li
						key={`${row.targetKey}:${row.documentType}:${row.storyKind ?? "any"}`}
						className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
					>
						<div className="min-w-0">
							<p className="truncate text-sm font-medium">
								{row.actionLabel}
							</p>
							<p className="truncate text-muted-foreground text-xs">
								<Link
									href={`${basePath}/prompts/${row.promptId}`}
									className="hover:underline"
								>
									{row.promptName}
								</Link>
							</p>
							{isSuperseded(row.targetKey, row.documentType) && (
								<p
									data-testid="my-override-superseded-note"
									className="text-muted-foreground text-xs"
								>
									{tSuperseded("actionNote")}
								</p>
							)}
						</div>
						<Button
							variant="ghost"
							size="sm"
							disabled={busy}
							onClick={() => handBack(row)}
						>
							Hand back
						</Button>
					</li>
				))}
			</ul>
		</div>
	);
}
