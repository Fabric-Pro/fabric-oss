import { Spinner } from "@shared/components/Spinner";
import { Skeleton } from "@ui/components/skeleton";

/**
 * Shown the moment a work item is opened, while its page renders on the
 * server. Without it the previous page stayed on screen with no sign that
 * the click registered.
 */
export default function Loading() {
	return (
		<output aria-live="polite" className="flex flex-col gap-6 p-6">
			<div className="flex items-center gap-2 text-sm text-muted-foreground">
				<Spinner />
				Opening work item…
			</div>
			<div className="space-y-3">
				<Skeleton className="h-8 w-2/3" />
				<Skeleton className="h-4 w-1/3" />
			</div>
			<div className="grid gap-6 lg:grid-cols-[1fr_320px]">
				<div className="space-y-3">
					<Skeleton className="h-4 w-full" />
					<Skeleton className="h-4 w-11/12" />
					<Skeleton className="h-4 w-10/12" />
					<Skeleton className="h-40 w-full" />
				</div>
				<div className="space-y-3">
					<Skeleton className="h-24 w-full" />
					<Skeleton className="h-24 w-full" />
				</div>
			</div>
		</output>
	);
}
