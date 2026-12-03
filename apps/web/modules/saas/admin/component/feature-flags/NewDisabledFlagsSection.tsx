"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { toast } from "sonner";

export function featureFlagRowId(key: string): string {
	return `feature-flag-${key}`;
}

/**
 * Feature flags an upgrade added that are still off. Listing them never
 * changes a flag; "Mark as reviewed" only hides them for every admin of this
 * installation.
 */
export function NewDisabledFlagsSection({
	onGoToControl,
}: {
	onGoToControl: () => void;
}) {
	const queryClient = useQueryClient();
	const { data } = useQuery(
		orpc.admin.featureFlags.newDisabled.queryOptions({ input: {} }),
	);
	const markReviewed = useMutation({
		...orpc.admin.featureFlags.markReviewed.mutationOptions(),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: orpc.admin.featureFlags.newDisabled.key(),
			});
		},
		onError: (error: Error) => {
			toast.error("Failed to mark feature flags as reviewed", {
				description: error.message,
			});
		},
	});

	const flags = data?.flags ?? [];
	if (flags.length === 0) {
		return null;
	}

	return (
		<section
			aria-labelledby="new-disabled-feature-flags-heading"
			className="space-y-3 rounded-lg border bg-muted p-4"
		>
			<p className="app-editorial-label">Feature flags</p>
			<h2
				id="new-disabled-feature-flags-heading"
				className="font-medium text-base"
			>
				New since your last upgrade
			</h2>
			<p className="text-muted-foreground text-sm">
				This upgrade added these feature flags in the off state. They
				stay off until an administrator enables them.
			</p>
			<ul className="space-y-2">
				{flags.map((flag) => (
					<li
						key={flag.key}
						className="flex flex-wrap items-start justify-between gap-3 rounded-md border bg-card p-3"
					>
						<div className="flex-1 space-y-0.5">
							<p className="font-medium text-sm">{flag.label}</p>
							<p className="text-muted-foreground text-sm">
								{flag.description}
							</p>
							<p className="text-muted-foreground text-xs">Off</p>
						</div>
						<a
							href={`#${featureFlagRowId(flag.key)}`}
							onClick={(event) => {
								event.preventDefault();
								onGoToControl();
								requestAnimationFrame(() => {
									const row = document.getElementById(
										featureFlagRowId(flag.key),
									);
									row?.scrollIntoView({ block: "start" });
									row?.focus();
								});
							}}
							className="rounded-sm text-primary text-sm underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
						>
							Go to control
							<span className="sr-only"> for {flag.label}</span>
						</a>
					</li>
				))}
			</ul>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={markReviewed.isPending}
				onClick={() =>
					markReviewed.mutate({ keys: flags.map((flag) => flag.key) })
				}
			>
				Mark as reviewed
			</Button>
		</section>
	);
}
