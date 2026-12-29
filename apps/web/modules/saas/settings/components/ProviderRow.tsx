import type { ReactNode } from "react";

export function ProviderRow({
	name,
	children,
}: {
	name: string;
	children: ReactNode;
}) {
	return (
		<fieldset
			aria-label={name}
			className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-border/70 py-3 first:border-t"
		>
			{children}
		</fieldset>
	);
}

export function ProviderSection({
	title,
	description,
	children,
}: {
	title: string;
	description: string;
	children: ReactNode;
}) {
	return (
		<section className="min-w-0 space-y-4">
			<header className="space-y-1">
				<h3 className="text-sm font-semibold">{title}</h3>
				<p className="max-w-prose text-[13px] leading-5 text-muted-foreground">
					{description}
				</p>
			</header>
			{children}
		</section>
	);
}
