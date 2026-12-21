"use client";

import { Slot } from "@radix-ui/react-slot";
import {
	formatDurationMinutes,
	PROJECT_BILLING_MODEL_LABELS,
	type ProjectBillingModel,
	TIME_ACTIVITY_LABELS,
} from "@repo/utils/time-tracking";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@ui/components/hover-card";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { cn } from "@ui/lib";
import { useLocale, useTranslations } from "next-intl";
import {
	type ComponentProps,
	type MouseEvent,
	type PointerEvent,
	type ReactElement,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { useMediaQuery } from "usehooks-ts";
import { longDateLabel } from "../lib/date-labels";
import type { TimeEntry } from "../lib/time-entry-model";
import { entryTimeRange } from "../lib/zoned-time";

const HOVER_OPEN_DELAY_MS = 300;
const HOVER_CLOSE_DELAY_MS = 150;
/** Entries a week-cell card lists before "+N more", so it never needs a scrollbar. */
const WEEK_CELL_ENTRY_LIMIT = 3;
/** Gap kept between a panel and the screen edge; matches the 2rem width cap. */
const SCREEN_EDGE_GAP_PX = 16;

/**
 * The saved fields a quick view shows. My time and the work item page pass
 * their own entries; a report also passes whose entry it is.
 */
export type QuickViewEntry = Pick<
	TimeEntry,
	| "workDate"
	| "timezone"
	| "projectName"
	| "activity"
	| "billable"
	| "durationMinutes"
	| "description"
	| "storyIdentifier"
	| "storyTitle"
	| "startAt"
	| "stopAt"
> & { userName?: string; billingModel?: ProjectBillingModel };

/**
 * Everything saved on one entry, as a definition list. A field the entry
 * does not have (work item, start and stop, note) is left out rather than
 * filled with a placeholder.
 */
function TimeEntryDetails({ entry }: { entry: QuickViewEntry }) {
	const t = useTranslations("timeTracking.quickView");
	const locale = useLocale();
	const range = entryTimeRange(entry);
	const fields: [string, string, boolean?][] = [
		[t("date"), longDateLabel(entry.workDate, locale)],
	];
	if (entry.userName) {
		fields.push([t("person"), entry.userName]);
	}
	// Keep the shared fields in export order without forcing CSV-only
	// representations (decimal hours or split timestamps) into the UI.
	fields.push([t("project"), entry.projectName]);
	if (entry.billingModel) {
		fields.push([
			t("projectType"),
			PROJECT_BILLING_MODEL_LABELS[entry.billingModel],
		]);
	}
	if (entry.storyIdentifier) {
		fields.push([
			t("workItem"),
			[entry.storyIdentifier, entry.storyTitle].filter(Boolean).join(" "),
		]);
	}
	fields.push(
		[t("activity"), TIME_ACTIVITY_LABELS[entry.activity]],
		[t("duration"), formatDurationMinutes(entry.durationMinutes)],
		[t("billing"), entry.billable ? t("billable") : t("nonBillable")],
	);
	if (entry.description) {
		fields.push([t("note"), entry.description, true]);
	}
	if (range) {
		fields.push([t("time"), `${range} · ${entry.timezone}`]);
	}

	return (
		<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
			{fields.map(([label, value, preserveWhitespace]) => (
				<div key={label} className="contents">
					<dt className="text-muted-foreground">{label}</dt>
					<dd
						className={cn(
							"min-w-0 break-words tabular-nums",
							preserveWhitespace && "whitespace-pre-wrap",
						)}
					>
						{value}
					</dd>
				</div>
			))}
		</dl>
	);
}

/**
 * The saved details of one entry, opened from `children` (a button). A click,
 * Enter or Space opens it as a popover that takes focus, so a long note
 * scrolls from the keyboard and Escape returns focus to the button. Resting
 * the mouse on the button opens the same panel without taking focus, and it
 * closes when the mouse leaves both.
 *
 * It renders only the entry it is given: it fetches and writes nothing.
 */
export function TimeEntryQuickView({
	entry,
	side,
	children,
}: {
	entry: QuickViewEntry;
	/** Where the panel opens relative to the button; below by default. */
	side?: ComponentProps<typeof PopoverContent>["side"];
	children: ReactElement;
}) {
	const t = useTranslations("timeTracking.quickView");
	const [open, setOpen] = useState(false);
	// How the open panel was opened. Kept past closing: the close handler
	// runs after `open` is already false and still needs to know.
	const openedBy = useRef<"hover" | "click">("click");
	const content = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const timer = useRef<number | undefined>(undefined);
	useEffect(() => () => window.clearTimeout(timer.current), []);

	const show = (by: "hover" | "click") => {
		window.clearTimeout(timer.current);
		openedBy.current = by;
		setOpen(true);
	};
	const pointerEnter = (event: PointerEvent) => {
		if (event.pointerType !== "mouse") {
			return;
		}
		window.clearTimeout(timer.current);
		if (!open) {
			timer.current = window.setTimeout(
				() => show("hover"),
				HOVER_OPEN_DELAY_MS,
			);
		}
	};
	const pointerLeave = (event: PointerEvent) => {
		if (event.pointerType !== "mouse") {
			return;
		}
		window.clearTimeout(timer.current);
		if (!open || openedBy.current === "hover") {
			timer.current = window.setTimeout(
				() => setOpen(false),
				HOVER_CLOSE_DELAY_MS,
			);
		}
	};
	// A click on a panel the mouse already opened pins it and moves focus
	// into it, rather than letting the trigger toggle it shut.
	const click = (event: MouseEvent) => {
		if (open && openedBy.current === "hover") {
			event.preventDefault();
			show("click");
			content.current?.focus();
		}
	};

	return (
		<Popover
			open={open}
			onOpenChange={(next) => (next ? show("click") : setOpen(false))}
		>
			<PopoverTrigger
				asChild
				ref={trigger}
				onPointerEnter={pointerEnter}
				onPointerLeave={pointerLeave}
				onClick={click}
			>
				{children}
			</PopoverTrigger>
			<PopoverContent
				side={side}
				align="start"
				collisionPadding={SCREEN_EDGE_GAP_PX}
				ref={content}
				aria-label={t("title")}
				data-testid="time-entry-quick-view"
				onPointerEnter={pointerEnter}
				onPointerLeave={pointerLeave}
				// A panel the mouse opened never moves focus, in or out:
				// whatever the user was typing in keeps it.
				onOpenAutoFocus={(event) => {
					if (openedBy.current === "hover") {
						event.preventDefault();
					}
				}}
				onCloseAutoFocus={(event) => {
					if (openedBy.current === "hover") {
						event.preventDefault();
					}
				}}
				// The click that pins a hover-opened panel lands on the button,
				// outside the panel. Radix would then skip returning focus on
				// close, so Escape would drop focus on the page.
				onInteractOutside={(event) => {
					if (
						event.target instanceof Node &&
						trigger.current?.contains(event.target)
					) {
						event.preventDefault();
					}
				}}
				className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto"
			>
				<TimeEntryDetails entry={entry} />
			</PopoverContent>
		</Popover>
	);
}

/**
 * One entry of a week-cell card: activity, start and stop, duration, billing,
 * the work item and the full note with its line breaks.
 */
function WeekCellEntry({ entry }: { entry: TimeEntry }) {
	const t = useTranslations("timeTracking.quickView");
	const range = entryTimeRange(entry);

	return (
		<li className="space-y-0.5 py-2 first:pt-0 last:pb-0">
			<div className="flex items-baseline justify-between gap-3">
				<span className="min-w-0 truncate">
					<span className="font-medium">
						{TIME_ACTIVITY_LABELS[entry.activity]}
					</span>
					{range ? (
						<span className="text-muted-foreground tabular-nums">
							{` · ${range}`}
						</span>
					) : null}
				</span>
				<span className="shrink-0 tabular-nums">
					{formatDurationMinutes(entry.durationMinutes)}
					{entry.billable ? null : (
						<span className="text-muted-foreground">
							{` · ${t("nonBillable")}`}
						</span>
					)}
				</span>
			</div>
			{entry.storyIdentifier ? (
				<p className="break-words text-muted-foreground">
					<span className="font-mono">{entry.storyIdentifier}</span>{" "}
					{entry.storyTitle}
				</p>
			) : null}
			{entry.description ? (
				<p className="whitespace-pre-wrap break-words">
					{entry.description}
				</p>
			) : null}
		</li>
	);
}

/**
 * The entries behind one week-table cell, opened by hovering or focusing the
 * cell's button. It lists the first few entries in full and counts the rest;
 * a tall card scrolls under the pointer. The button's click still opens the
 * day, where every entry has its own quick view. Screen readers
 * get a short list of the entries through `aria-describedby`; the card itself
 * is portaled and silent. On a device that cannot hover, a tap opens the day
 * at once, so the card is left out: its trigger's touch handler only logs a
 * passive-listener warning there.
 */
export function WeekCellQuickView({
	entries,
	children,
}: {
	entries: readonly TimeEntry[];
	children: ReactElement;
}) {
	const t = useTranslations("timeTracking.entry");
	const tQuickView = useTranslations("timeTracking.quickView");
	const locale = useLocale();
	const descriptionId = useId();
	const cannotHover = useMediaQuery("(hover: none)", {
		initializeWithValue: false,
	});
	const [first] = entries;
	const hiddenCount = Math.max(0, entries.length - WEEK_CELL_ENTRY_LIMIT);
	const description = (
		<span id={descriptionId} hidden>
			{entries
				.map((entry) =>
					t("summary", {
						duration: formatDurationMinutes(entry.durationMinutes),
						activity: TIME_ACTIVITY_LABELS[entry.activity],
					}),
				)
				.join("; ")}
		</span>
	);

	if (cannotHover) {
		return (
			<>
				<Slot aria-describedby={descriptionId}>{children}</Slot>
				{description}
			</>
		);
	}

	return (
		<>
			<HoverCard
				openDelay={HOVER_OPEN_DELAY_MS}
				closeDelay={HOVER_CLOSE_DELAY_MS}
			>
				<HoverCardTrigger asChild aria-describedby={descriptionId}>
					{children}
				</HoverCardTrigger>
				<HoverCardContent
					align="end"
					collisionPadding={SCREEN_EDGE_GAP_PX}
					data-testid="week-cell-quick-view"
					className="max-h-[min(24rem,var(--radix-hover-card-content-available-height))] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto text-xs"
				>
					{first ? (
						<p className="mb-2 font-medium">
							{`${longDateLabel(first.workDate, locale)} · ${first.projectName}`}
						</p>
					) : null}
					<ul className="divide-y divide-border">
						{entries
							.slice(0, WEEK_CELL_ENTRY_LIMIT)
							.map((entry) => (
								<WeekCellEntry key={entry.id} entry={entry} />
							))}
					</ul>
					{hiddenCount > 0 ? (
						<p className="mt-2 text-muted-foreground">
							{tQuickView("moreEntries", { count: hiddenCount })}
						</p>
					) : null}
					<p className="mt-2 border-border border-t pt-2 text-muted-foreground">
						{tQuickView("openDay")}
					</p>
				</HoverCardContent>
			</HoverCard>
			{description}
		</>
	);
}
