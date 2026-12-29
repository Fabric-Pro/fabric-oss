import type { ReactNode } from "react";

export function ChatComposerHeader({
	compact,
	showSelection,
	showActions,
	selection,
	children,
}: {
	compact?: boolean;
	showSelection: boolean;
	showActions: boolean;
	selection: ReactNode;
	children: ReactNode;
}) {
	if (compact) {
		if (!showSelection && !showActions) {
			return null;
		}
		return (
			<div className="flex min-w-0 flex-wrap items-center gap-1">
				{showSelection && selection}
				{showActions && children}
			</div>
		);
	}
	return (
		<div className="flex w-full min-w-0 flex-wrap items-center gap-1">
			{showSelection && (
				<div className="flex h-8 min-w-0 max-w-full items-center gap-2 overflow-x-auto whitespace-nowrap px-1 [scrollbar-width:thin] [&>*]:shrink-0">
					{selection}
				</div>
			)}
			{showActions && (
				<div className="flex h-8 min-w-0 max-w-full items-center gap-2 overflow-x-auto whitespace-nowrap px-1 [scrollbar-width:thin] [&>*]:shrink-0">
					{children}
				</div>
			)}
		</div>
	);
}
