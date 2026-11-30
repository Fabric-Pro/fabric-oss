"use client";

import {
	PARLUME_OPERATING_MODES,
	type ParlumeOperatingMode,
} from "@repo/utils/parlume-mode";
import { Label } from "@ui/components/label";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import { OPERATING_MODE_LABELS } from "../lib/parlume-format";

const DESCRIPTIONS: Record<ParlumeOperatingMode, string> = {
	NOTES: "Joins, transcribes and writes notes. Never answers or speaks.",
	LISTEN: "Also answers requests in the meeting chat and on the Parlume page. Never speaks.",
	VOICE: "Also answers aloud in the meeting.",
};

function isOperatingMode(value: string): value is ParlumeOperatingMode {
	return PARLUME_OPERATING_MODES.some((mode) => mode === value);
}

/** What Parlume does in the meeting: notes only, listen, or voice. */
export function ParlumeOperatingModePicker({
	mode,
	onChange,
	disabled,
	idPrefix = "parlume",
}: {
	mode: ParlumeOperatingMode;
	onChange: (mode: ParlumeOperatingMode) => void;
	disabled: boolean;
	/** Keeps element ids unique where several pickers share a page. */
	idPrefix?: string;
}) {
	const labelId = `${idPrefix}-operating-mode-label`;
	const hintId = `${idPrefix}-operating-mode-hint`;
	return (
		<div className="min-w-0 space-y-2">
			<span
				id={labelId}
				className="block text-sm font-medium leading-none"
			>
				What Parlume does in the meeting
			</span>
			<p id={hintId} className="text-xs text-muted-foreground">
				Set when Parlume joins. It does not change during the meeting.
			</p>
			<RadioGroup
				aria-labelledby={labelId}
				aria-describedby={hintId}
				value={mode}
				onValueChange={(value) => {
					if (isOperatingMode(value)) {
						onChange(value);
					}
				}}
				disabled={disabled}
				className="grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]"
			>
				{PARLUME_OPERATING_MODES.map((option) => {
					const id = `${idPrefix}-operating-mode-${option.toLowerCase()}`;
					return (
						<Label
							key={option}
							htmlFor={id}
							className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3 font-normal leading-normal has-[[data-state=checked]]:border-foreground"
						>
							<RadioGroupItem
								id={id}
								value={option}
								className="mt-0.5"
								aria-labelledby={`${id}-title`}
								aria-describedby={`${id}-description`}
							/>
							<span className="flex flex-col gap-0.5">
								<span
									id={`${id}-title`}
									className="text-sm font-medium"
								>
									{OPERATING_MODE_LABELS[option]}
								</span>
								<span
									id={`${id}-description`}
									className="text-xs text-muted-foreground"
								>
									{DESCRIPTIONS[option]}
								</span>
							</span>
						</Label>
					);
				})}
			</RadioGroup>
		</div>
	);
}
