"use client";

/**
 * Hand edits of Overview items (Fizzy #2188), one command per change, never a
 * whole-array rewrite: add, edit text, classify, set a goal's horizon, remove.
 *
 * An entry with no item yet (`itemId === null`) is addressed by its section,
 * exact label and ordinal; the label is sent byte for byte. A text edit sends
 * the revision it was read at, so a concurrent change is refused with
 * `OVERVIEW_ITEM_CHANGED` instead of being overwritten; the page then rereads
 * the Overview and says so. Every command on an existing item (edit text,
 * classify, horizon, remove) sends that revision.
 */

import type {
	OverviewClassification,
	OverviewGoalHorizon,
	OverviewItemSection,
} from "@repo/utils/project-overview";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { errorDataCode, itemErrorKey } from "./overview-copy";
import type {
	InvalidateOverviewOptions,
	OverviewItemView,
} from "./useProjectOverview";

type ItemRef =
	| { itemId: string }
	| { section: OverviewItemSection; label: string; ordinal: number };

function overviewItemRef(item: OverviewItemView): ItemRef {
	return item.itemId !== null
		? { itemId: item.itemId }
		: {
				section: item.address.section,
				label: item.address.label,
				ordinal: item.address.ordinal,
			};
}

/** The revision the item was read at; none for an entry with no item yet. */
function readRevision(item: OverviewItemView): { expectedRevision?: number } {
	return item.revision !== null ? { expectedRevision: item.revision } : {};
}

export type OverviewItemCommand =
	| {
			action: "add";
			section: OverviewItemSection;
			label: string;
			classification?: OverviewClassification;
			horizon?: OverviewGoalHorizon;
	  }
	| { action: "editText"; item: OverviewItemView; label: string }
	| {
			action: "classify";
			item: OverviewItemView;
			classification: OverviewClassification;
	  }
	| {
			action: "setHorizon";
			item: OverviewItemView;
			horizon: OverviewGoalHorizon;
	  }
	| { action: "remove"; item: OverviewItemView };

function send(projectId: string, command: OverviewItemCommand) {
	const api = orpcClient.projects.overview;
	switch (command.action) {
		case "add":
			return api.addItem({
				projectId,
				section: command.section,
				label: command.label,
				...(command.classification
					? { classification: command.classification }
					: {}),
				...(command.horizon ? { horizon: command.horizon } : {}),
			});
		case "editText":
			return api.editItemText({
				projectId,
				item: overviewItemRef(command.item),
				label: command.label,
				...readRevision(command.item),
			});
		case "classify":
			return api.classifyItem({
				projectId,
				item: overviewItemRef(command.item),
				classification: command.classification,
				...readRevision(command.item),
			});
		case "setHorizon":
			return api.setGoalHorizon({
				projectId,
				item: overviewItemRef(command.item),
				horizon: command.horizon,
				...readRevision(command.item),
			});
		case "remove":
			return api.removeItem({
				projectId,
				item: overviewItemRef(command.item),
				...readRevision(command.item),
			});
	}
}

export type OverviewCommandResult = "applied" | "refused" | "stale";

/** Errors after which the page's copy of the Overview is known to be old. */
const REREAD_ON = new Set(["OVERVIEW_ITEM_CHANGED", "OVERVIEW_ITEM_NOT_FOUND"]);

export function useOverviewItemCommands(
	projectId: string,
	invalidate: (options?: InvalidateOverviewOptions) => Promise<void> | void,
) {
	const t = useTranslations("projects.overviewRefresh");
	const mutation = useMutation({
		mutationFn: (command: OverviewItemCommand) => send(projectId, command),
	});
	const { mutateAsync } = mutation;
	// Commands still running, reread included: until the reread lands, the
	// page holds the revisions the command just moved, and a second command
	// would be refused as someone else's change.
	const [running, setRunning] = useState(0);

	/**
	 * Runs one command. `stale` means the page's copy of the item was old
	 * (changed or removed by someone else): the Overview is reread, and an
	 * editor holding that copy must close rather than resend it.
	 */
	const run = useCallback(
		async (
			command: OverviewItemCommand,
		): Promise<OverviewCommandResult> => {
			setRunning((count) => count + 1);
			try {
				await mutateAsync(command);
				// The readiness provider rereads after any mutation success.
				await invalidate({ readiness: false });
				return "applied";
			} catch (error) {
				toast.error(t(itemErrorKey(error)));
				if (REREAD_ON.has(errorDataCode(error) ?? "")) {
					await invalidate();
					return "stale";
				}
				return "refused";
			} finally {
				setRunning((count) => count - 1);
			}
		},
		[mutateAsync, invalidate, t],
	);

	return { run, isPending: running > 0 };
}
