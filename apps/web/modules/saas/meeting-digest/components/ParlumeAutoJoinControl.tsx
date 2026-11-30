"use client";

import {
	PARLUME_JOIN_NOTICE_BODY,
	PARLUME_JOIN_NOTICE_PAUSE,
	PARLUME_JOIN_NOTICE_TITLE,
} from "@repo/utils/parlume-join-notice";
import { parlumeModeAllows } from "@repo/utils/parlume-mode";
import { ParlumeModePicker } from "@saas/parlume/components/ParlumeModePicker";
import { ParlumeOperatingModePicker } from "@saas/parlume/components/ParlumeOperatingModePicker";
import { ParlumeSuggestionAudiencePicker } from "@saas/parlume/components/ParlumeSuggestionAudiencePicker";
import { ParlumeSuggestionsToggle } from "@saas/parlume/components/ParlumeSuggestionsToggle";
import { endReasonLabel } from "@saas/parlume/lib/parlume-format";
import { MONO_LABEL } from "@saas/parlume/lib/parlume-styles";
import { useSettingsReturnUrl } from "@saas/settings/hooks/use-settings-return-url";
import { Label } from "@ui/components/label";
import { Switch } from "@ui/components/switch";
import { format } from "date-fns";
import { CircleAlertIcon } from "lucide-react";
import Link from "next/link";
import type {
	ParlumeAttendanceSummary,
	ParlumeAutoJoinSettings,
	ParlumeAutoJoinState,
} from "../hooks/use-meeting-digest";

const FIX_PAGES = [
	{
		phrase: "Settings → Integrations",
		page: "integrations",
		label: "Open Integrations",
	},
	{
		phrase: "Settings → Meeting assistant",
		page: "meeting-assistant",
		label: "Open Meeting assistant",
	},
	{
		phrase: "Settings → AI Providers",
		page: "ai-providers",
		label: "Open AI Providers",
	},
] as const;

/**
 * The settings page an auto-join error names, if any. Every message the
 * server writes that a setting can fix ends by naming its page.
 */
export function autoJoinFixLink(
	error: string,
	settingsBasePath: string,
): { href: string; label: string } | null {
	const fix = FIX_PAGES.find((candidate) => error.includes(candidate.phrase));
	return fix
		? { href: `${settingsBasePath}/${fix.page}`, label: fix.label }
		: null;
}

/** Why Parlume did not join a meeting, as the attendance line says it. */
function notJoinedReason(endReason: string | null): string {
	switch (endReason) {
		case null:
		case "START_FAILED":
			return "the join request failed";
		case "SELECTION_WITHDRAWN":
			return "selection withdrawn before it joined";
		default: {
			const label = endReasonLabel(endReason) ?? "";
			return label.charAt(0).toLowerCase() + label.slice(1);
		}
	}
}

/**
 * Whether Parlume attended the series' latest meeting it was asked to join.
 * This is attendance, never the selection: a selected series can show a
 * meeting Parlume did not get into.
 */
export function parlumeAttendanceLine(
	attempt: ParlumeAttendanceSummary | null,
): string {
	if (!attempt) {
		return "No join attempt yet";
	}
	if (attempt.joinedAt) {
		return `Last meeting: joined ${format(new Date(attempt.joinedAt), "MMM d, yyyy")}`;
	}
	switch (attempt.status) {
		case "PENDING":
		case "JOINING":
			return "Last meeting: trying to join";
		case "ACTIVE":
		case "FINALIZING":
		case "LEAVING":
		case "STOP_FAILED":
		case "ENDED":
		case "FAILED":
			return `Last meeting: did not join — ${notJoinedReason(attempt.endReason)}`;
		default: {
			const unreachable: never = attempt.status;
			return unreachable;
		}
	}
}

const DEFAULT_STATE: ParlumeAutoJoinState = {
	enabled: false,
	mode: "NOTES",
	toolsReadOnly: true,
	suggestionsEnabled: true,
	suggestionAudience: "TEAM",
	enabledBy: null,
	enabledAt: null,
	error: null,
	errorAt: null,
	syncStopped: false,
	lastAttempt: null,
};

/**
 * One linked series' Parlume selection switch and, while it is selected,
 * the operating mode, read-only, chat-suggestion and suggestion-audience
 * choices its joins use. Below it, apart from the selection, whether
 * Parlume attended the series' latest meeting.
 */
export function ParlumeAutoJoinControl({
	linkedMeetingId,
	subject,
	state,
	settingsBasePath,
	pending,
	onChange,
}: {
	linkedMeetingId: string;
	subject: string | null;
	state: ParlumeAutoJoinState | null | undefined;
	/** `/app/{org}/settings`, where an error's fix link points. */
	settingsBasePath: string;
	pending: boolean;
	onChange: (settings: ParlumeAutoJoinSettings) => void;
}) {
	const withReturn = useSettingsReturnUrl();
	const current = state ?? DEFAULT_STATE;
	const idPrefix = `parlume-auto-join-${linkedMeetingId}`;
	const switchId = `${idPrefix}-switch`;
	// The mode is sent only when it is changed: a series being selected
	// takes Notes only, and one already selected keeps its own.
	const settings: ParlumeAutoJoinSettings = {
		enabled: current.enabled,
		toolsReadOnly: current.toolsReadOnly,
		suggestionsEnabled: current.suggestionsEnabled,
		suggestionAudience: current.suggestionAudience,
	};
	const answers = parlumeModeAllows(current.mode, "answers");
	const suggests = parlumeModeAllows(current.mode, "suggestions");
	const fix = current.error
		? autoJoinFixLink(current.error, settingsBasePath)
		: null;
	return (
		<div className="space-y-3 rounded-md bg-muted/40 p-3">
			<div className="flex items-start gap-3">
				<Switch
					id={switchId}
					checked={current.enabled}
					onCheckedChange={(enabled) =>
						onChange({ ...settings, enabled })
					}
					// A switch already on stays operable so it can be turned off.
					disabled={
						pending || (current.syncStopped && !current.enabled)
					}
					aria-describedby={`${switchId}-description`}
					className="mt-0.5"
				/>
				<div className="space-y-0.5">
					<Label htmlFor={switchId} className="text-sm font-medium">
						Select this series for Parlume
						<span className="sr-only">
							{" "}
							({subject ?? "this meeting"})
						</span>
					</Label>
					<p
						id={`${switchId}-description`}
						className="text-xs text-muted-foreground"
					>
						{current.syncStopped
							? "Syncing is stopped for this series, so Parlume cannot try to join it. Resume syncing in the project's Settings → Meeting Transcript Sync first."
							: "When the series is selected, Parlume tries to join each of its meetings about a minute before it starts, with no invite needed. Selecting it does not mean Parlume attended: the organizer may need to admit it from the lobby. Turn it off to withdraw the selection. When Parlume is admitted, it posts this notice in the meeting chat:"}
					</p>
					{!current.syncStopped && (
						<blockquote className="mt-1.5 space-y-0.5 border-l-2 border-border pl-3 text-xs text-muted-foreground">
							<p className="font-medium text-foreground">
								{PARLUME_JOIN_NOTICE_TITLE}
							</p>
							<p>{PARLUME_JOIN_NOTICE_BODY}</p>
							<p>{PARLUME_JOIN_NOTICE_PAUSE}</p>
						</blockquote>
					)}
				</div>
			</div>

			{current.enabled && (
				<div className="space-y-3 sm:pl-12">
					<p className="text-xs text-muted-foreground">
						{current.enabledBy
							? `Selected by ${current.enabledBy.name}${current.enabledAt ? ` on ${format(new Date(current.enabledAt), "MMM d, yyyy")}` : ""}. Joins use their Teams calendar and their permissions.`
							: "The person who selected this series no longer has an account. Turn it off and on again to keep it working."}
					</p>
					<ParlumeOperatingModePicker
						mode={current.mode}
						onChange={(mode) => onChange({ ...settings, mode })}
						disabled={pending}
						idPrefix={idPrefix}
					/>
					{answers && (
						<ParlumeModePicker
							toolsReadOnly={current.toolsReadOnly}
							onChange={(toolsReadOnly) =>
								onChange({ ...settings, toolsReadOnly })
							}
							disabled={pending}
							idPrefix={idPrefix}
						/>
					)}
					{suggests && (
						<ParlumeSuggestionsToggle
							checked={current.suggestionsEnabled}
							onChange={(suggestionsEnabled) =>
								onChange({ ...settings, suggestionsEnabled })
							}
							disabled={pending}
							idPrefix={idPrefix}
						/>
					)}
					{suggests && current.suggestionsEnabled && (
						<div className="sm:pl-12">
							<ParlumeSuggestionAudiencePicker
								audience={current.suggestionAudience}
								onChange={(suggestionAudience) =>
									onChange({
										...settings,
										suggestionAudience,
									})
								}
								disabled={pending}
								idPrefix={idPrefix}
							/>
						</div>
					)}
				</div>
			)}

			<div className="space-y-0.5 border-t border-border pt-3">
				<span className={`block ${MONO_LABEL}`}>Attendance</span>
				<p className="text-sm" data-testid={`${idPrefix}-attendance`}>
					{parlumeAttendanceLine(current.lastAttempt)}
				</p>
			</div>

			{current.error && (
				<p className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
					<CircleAlertIcon
						className="mt-0.5 size-4 shrink-0 text-destructive"
						aria-hidden="true"
					/>
					<span className="space-x-1.5">
						<span className="text-foreground">{current.error}</span>
						{fix && (
							<Link
								href={withReturn(fix.href)}
								className="text-primary underline underline-offset-4"
							>
								{fix.label}
							</Link>
						)}
					</span>
				</p>
			)}
		</div>
	);
}
