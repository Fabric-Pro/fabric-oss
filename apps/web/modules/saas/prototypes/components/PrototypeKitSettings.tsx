"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Card } from "@ui/components/card";
import { Label } from "@ui/components/label";
import { Switch } from "@ui/components/switch";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";

/**
 * Settings ▸ Development: whether this project is built on the Fabric UI kit
 * (Fizzy #2611), so its prototypes use the kit's own theme instead of the
 * design document's. Rendered for project admins and owners only, while the
 * PROTOTYPE_SANDBOX flag is on; the server enforces both.
 */
export function PrototypeKitSettings({
	project,
}: {
	project: {
		id: string;
		organizationId?: string | null;
		usesFabricUiKit?: boolean | null;
	};
}) {
	const t = useTranslations("projects.stories.prototype");
	const queryClient = useQueryClient();
	const [override, setOverride] = useState<boolean | null>(null);
	const saved = project.usesFabricUiKit ?? false;
	const checked = override ?? saved;

	useEffect(() => {
		if (override !== null && saved === override) {
			setOverride(null);
		}
	}, [saved, override]);

	const update = useMutation(
		orpc.prototypes.setFabricUiKit.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({
					queryKey: orpc.projects.get.queryKey({
						input: {
							id: project.id,
							organizationId: project.organizationId ?? null,
						},
					}),
				});
			},
			onError: (error) => {
				setOverride(null);
				toast.error(error.message);
			},
		}),
	);

	return (
		<Card className="flex items-start justify-between gap-4 px-4 py-5 sm:px-6">
			<div className="min-w-0">
				<Label htmlFor="project-prototype-fabric-ui-kit">
					{t("kitSettingLabel")}
				</Label>
				<p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
					{t("kitSettingDescription")}
				</p>
			</div>
			<Switch
				id="project-prototype-fabric-ui-kit"
				checked={checked}
				className="mt-1.5"
				onCheckedChange={(next) => {
					if (update.isPending) {
						return;
					}
					setOverride(next);
					update.mutate({
						projectId: project.id,
						usesFabricUiKit: next,
					});
				}}
			/>
		</Card>
	);
}
