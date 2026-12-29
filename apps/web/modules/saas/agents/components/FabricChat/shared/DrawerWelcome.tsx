import { Button } from "@ui/components/button";
import type { QuickSuggestion } from "./types";

export interface DrawerStart {
	title: string;
	placeholder?: string;
	suggestions: Pick<QuickSuggestion, "label" | "value">[];
}

/** A starter fills the current composer. It never sends or replaces a draft. */
export function DrawerSuggestions({
	suggestions,
	onChoose,
}: {
	suggestions: DrawerStart["suggestions"];
	onChoose: (value: string) => void;
}) {
	if (!suggestions.length) {
		return null;
	}

	const choice = ({ label, value }: DrawerStart["suggestions"][number]) => (
		<Button
			key={label}
			type="button"
			variant="outline"
			size="sm"
			className="h-auto max-w-full whitespace-normal text-left"
			onClick={() => onChoose(value)}
		>
			{label}
		</Button>
	);
	return (
		<fieldset
			aria-label="Suggested prompts"
			className="mx-auto flex min-w-0 w-full max-w-3xl flex-wrap items-center gap-2 px-4 pb-4"
		>
			{suggestions.slice(0, 3).map(choice)}
			{suggestions.length > 3 && (
				<details className="group">
					<summary className="cursor-pointer rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
						More prompts
					</summary>
					<div className="mt-2 flex flex-wrap gap-2">
						{suggestions.slice(3).map(choice)}
					</div>
				</details>
			)}
		</fieldset>
	);
}
