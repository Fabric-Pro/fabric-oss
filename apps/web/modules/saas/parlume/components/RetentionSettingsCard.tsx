"use client";

import { SettingsItem } from "@saas/shared/components/SettingsItem";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Label } from "@ui/components/label";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import { useState } from "react";
import { toast } from "sonner";
import {
	errorMessage,
	type ParlumeSettings,
	TRANSCRIPT_RETENTION_CHOICES,
} from "../lib/meeting-assistant-settings";
import { SETTINGS_QUERY_KEY } from "../lib/query-keys";

/**
 * How long Fabric keeps what a meeting said. The hourly retention sweep
 * deletes a transcript once the period has passed, the meetings already kept
 * included; the notes stay.
 */
export function RetentionSettingsCard({
	organizationId,
	settings,
	readOnly,
}: {
	organizationId: string;
	settings: ParlumeSettings;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const [days, setDays] = useState(settings.retention.transcriptDays);

	const save = useMutation({
		mutationFn: () =>
			orpcClient.parlumeSettings.update({
				organizationId,
				transcriptRetentionDays: days,
			}),
		onSuccess: (next) => {
			queryClient.setQueryData(
				[SETTINGS_QUERY_KEY, organizationId],
				next,
			);
			setDays(next.retention.transcriptDays);
			toast.success("Retention settings saved.");
		},
		onError: (error) =>
			toast.error(errorMessage(error, "Could not save the settings.")),
	});

	return (
		<SettingsItem
			title="Transcript retention"
			description="How long Fabric keeps a meeting's transcript after the meeting. Once the period has passed, the transcript is deleted within the hour, including for meetings already kept. The meeting notes stay."
		>
			<div className="space-y-5">
				<fieldset className="space-y-2">
					<legend className="text-sm font-medium">
						Keep transcripts for
					</legend>
					<RadioGroup
						value={String(days)}
						onValueChange={(value) => {
							const choice = TRANSCRIPT_RETENTION_CHOICES.find(
								(option) => String(option.days) === value,
							);
							if (choice) {
								setDays(choice.days);
							}
						}}
						disabled={readOnly || save.isPending}
					>
						{TRANSCRIPT_RETENTION_CHOICES.map((option) => (
							<div
								key={option.days}
								className="flex items-center gap-2.5"
							>
								<RadioGroupItem
									value={String(option.days)}
									id={`parlume-retention-${option.days}`}
								/>
								<Label
									htmlFor={`parlume-retention-${option.days}`}
									className="font-normal"
								>
									{option.label}
								</Label>
							</div>
						))}
					</RadioGroup>
				</fieldset>

				{!readOnly && (
					<Button
						type="button"
						autoLoading={false}
						onClick={() => save.mutate()}
						disabled={save.isPending}
					>
						{save.isPending ? "Saving…" : "Save"}
					</Button>
				)}
			</div>
		</SettingsItem>
	);
}
