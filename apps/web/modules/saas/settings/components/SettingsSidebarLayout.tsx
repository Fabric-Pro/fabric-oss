"use client";

import { SHELL_LAUNCHER_CLEARANCE_CLASS } from "@saas/shared/lib/shell-layout";
import { Input } from "@ui/components/input";
import { cn } from "@ui/lib";
import { ChevronDownIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type PropsWithChildren, useRef, useState } from "react";
import type { SettingsMenuSection } from "./SettingsMenu";

type Props = PropsWithChildren<{
	menuItems: SettingsMenuSection[];
	labels: { settings: string; search: string; more: string; empty: string };
}>;

export function SettingsSidebarLayout({ children, menuItems, labels }: Props) {
	const pathname = usePathname();
	const tab = useSearchParams().get("tab");
	const location = tab
		? `${pathname}?tab=${encodeURIComponent(tab)}`
		: pathname;
	return (
		<div
			data-settings-layout=""
			className="grid min-w-0 gap-5 pt-3 lg:-mx-8 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-0 lg:pt-0"
		>
			<SettingsNavigation
				key={location}
				location={location}
				pathname={pathname}
				menuItems={menuItems}
				labels={labels}
			/>
			<div
				className={cn(
					"mx-auto min-w-0 w-full max-w-portal lg:px-8 lg:pt-12",
					SHELL_LAUNCHER_CLEARANCE_CLASS,
				)}
			>
				{children}
			</div>
		</div>
	);
}

function SettingsNavigation({
	location,
	pathname,
	menuItems,
	labels,
}: Props & { pathname: string; location: string }) {
	const [query, setQuery] = useState("");
	const onlyResult = useRef<HTMLAnchorElement>(null);
	const toggle = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const term = query.trim().toLowerCase();
	const items = menuItems.flatMap((group) => group.items);
	const current =
		items.find((item) => item.href === location) ??
		items.find(
			(item) =>
				pathname === item.href || pathname.startsWith(`${item.href}/`),
		);
	const groups = menuItems
		.map((group) => ({
			...group,
			items: group.items.filter(
				(item) =>
					!term ||
					[group.title, item.title, item.keywords].some((value) =>
						value?.toLowerCase().includes(term),
					),
			),
		}))
		.filter((group) => group.items.length);
	const singleMatch =
		term && groups.length === 1 && groups[0].items.length === 1;
	function link(item: SettingsMenuSection["items"][number]) {
		return (
			<li key={item.href}>
				<Link
					href={item.href}
					ref={singleMatch ? onlyResult : undefined}
					prefetch={false}
					onClick={(event) => {
						if (
							open &&
							location === item.href &&
							!event.metaKey &&
							!event.ctrlKey &&
							!event.shiftKey &&
							!event.altKey
						) {
							event.preventDefault();
							setOpen(false);
							setQuery("");
							toggle.current?.focus();
						}
					}}
					aria-current={item === current ? "page" : undefined}
					className="flex min-h-11 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-portal-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground lg:min-h-8 [&_svg]:size-4 [&_svg]:shrink-0"
				>
					{item.icon}
					{item.title}
				</Link>
			</li>
		);
	}
	return (
		<nav
			aria-label={labels.settings}
			data-onboarding-target="settings-nav"
			className="min-w-0 self-start lg:sticky lg:top-0 lg:h-dvh lg:overflow-y-auto lg:border-r lg:bg-card lg:px-2 lg:pt-2 lg:pb-16"
		>
			<button
				type="button"
				ref={toggle}
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className="flex min-h-11 w-full items-center justify-between rounded-md border bg-card px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
			>
				{current?.title ?? labels.settings}
				<ChevronDownIcon aria-hidden className="size-4" />
			</button>
			<div
				className={cn(
					"space-y-5 px-1 py-1 lg:block",
					!open && "hidden",
				)}
			>
				<form
					className="relative"
					aria-label={labels.search}
					autoComplete="off"
					onSubmit={(event) => event.preventDefault()}
				>
					<SearchIcon
						aria-hidden
						className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						type="search"
						name="settings-search"
						autoComplete="off"
						data-1p-ignore
						data-lpignore="true"
						data-form-type="other"
						aria-label={labels.search}
						placeholder={labels.search}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (
								event.nativeEvent.isComposing ||
								event.altKey ||
								event.ctrlKey ||
								event.metaKey ||
								event.shiftKey
							) {
								return;
							}
							if (event.key === "Escape" && query) {
								event.preventDefault();
								event.stopPropagation();
								setQuery("");
							} else if (
								event.key === "Enter" &&
								onlyResult.current
							) {
								event.preventDefault();
								onlyResult.current.click();
							}
						}}
						className="pl-8 text-base sm:text-sm"
					/>
				</form>
				{!groups.length && (
					<output className="px-2 text-sm text-muted-foreground">
						{labels.empty}
					</output>
				)}
				{groups.map((group) => {
					const items = (
						<ul key={group.items[0].href} className="space-y-0.5">
							{group.items.map(link)}
						</ul>
					);
					const name = group.title || labels.more;
					return group.secondary && !term ? (
						<details
							key={group.items[0].href}
							open={
								current !== undefined &&
								group.items.includes(current)
							}
							className="group"
						>
							<summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-2.5 text-sm hover:bg-portal-hover focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
								{name}
								<ChevronDownIcon
									aria-hidden
									className="size-4 text-muted-foreground group-open:rotate-180"
								/>
							</summary>
							{items}
						</details>
					) : (
						<div key={group.items[0].href}>
							{group.title && (
								<p className="mb-1 truncate px-2.5 text-sm font-medium">
									{group.title}
								</p>
							)}
							{items}
						</div>
					);
				})}
			</div>
		</nav>
	);
}
