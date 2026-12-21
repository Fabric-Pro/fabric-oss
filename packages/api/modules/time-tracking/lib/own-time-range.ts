import {
	inclusiveDaySpan,
	isIsoDate,
	MAX_TIME_LIST_SPAN_DAYS,
} from "@repo/utils/time-tracking";
import { z } from "zod";
import { INPUT_BOUNDS } from "../../../lib/zod-bounds";
import { workDateSchema } from "./entry-input";

export const listTimeEntriesInputSchema = z
	.object({
		organizationId: z.string().min(1).max(INPUT_BOUNDS.name),
		/** First work date, inclusive. */
		from: workDateSchema,
		/** Last work date, inclusive. */
		to: workDateSchema,
	})
	.refine(
		(input) => {
			// An unreadable date is already reported on its own field.
			if (!isIsoDate(input.from) || !isIsoDate(input.to)) {
				return true;
			}
			const span = inclusiveDaySpan(input.from, input.to);
			return span >= 1 && span <= MAX_TIME_LIST_SPAN_DAYS;
		},
		{
			message: `Choose a range of 1 to ${MAX_TIME_LIST_SPAN_DAYS} days, ending on or after its start`,
			path: ["to"],
		},
	);
