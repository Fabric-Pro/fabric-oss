"use client";
import { Button } from "@ui/components/button";
import { GridIcon, ListIcon } from "lucide-react";

type Layout = "grid" | "list";

export function CollectionViewSwitch({
	value,
	onChange,
}: {
	value: Layout;
	onChange: (view: Layout) => void;
}) {
	return (
		<fieldset className="flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5">
			<legend className="sr-only">Layout</legend>
			{(["grid", "list"] as const).map((view) => {
				const Icon = view === "grid" ? GridIcon : ListIcon;
				return (
					<Button
						key={view}
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={view === "grid" ? "Grid view" : "List view"}
						aria-pressed={value === view}
						onClick={() => onChange(view)}
						className="size-8 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs md:size-7"
					>
						<Icon className="size-4" aria-hidden />
					</Button>
				);
			})}
		</fieldset>
	);
}
