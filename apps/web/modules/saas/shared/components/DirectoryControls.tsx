"use client";
import {
	hasPermission,
	Permissions,
	resolveOrgPermissions,
} from "@repo/permissions";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";

import { Button } from "@ui/components/button";
import { SearchInput } from "@ui/components/search-input";
import { Search } from "lucide-react";
import { useState } from "react";
import { useDebounceValue } from "usehooks-ts";

// The API also checks membership and template ownership on every action.
export function useTemplateAccess(
	kind: "agent" | "automation",
	organizationId?: string,
) {
	const {
		basePath,
		userRole,
		organizationId: activeId,
	} = useOrganizationContext();
	const ready = !!organizationId && activeId === organizationId && !!userRole;
	const canManage =
		ready &&
		hasPermission(
			resolveOrgPermissions(userRole),
			kind === "agent"
				? Permissions.AGENT_TEMPLATE_MANAGE
				: Permissions.REPORT_TEMPLATE_MANAGE,
		);
	return { basePath, ready, canManage };
}

// Keep the cursor tied to the submitted term. Never fetch page one of the
// previous term while waiting for a new search to settle.
export function useDirectorySearch() {
	const [value, setValue] = useState("");
	const [term] = useDebounceValue(value.trim(), 220);
	const [page, setPage] = useState({ term: "", offset: 0 });
	if (page.term !== term) {
		setPage({ term, offset: 0 });
	}
	const offset = page.term === term ? page.offset : 0;
	const setOffset = (offset: number) => setPage({ term, offset });
	return { value, setValue, term, offset, setOffset };
}

export function DirectorySearch({
	label,
	"data-onboarding-target": target,
	value,
	onChange,
}: {
	label: string;
	"data-onboarding-target": string;
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<div
			className="relative min-w-0 flex-1"
			data-onboarding-target={target}
		>
			<Search
				aria-hidden
				className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
			/>
			<SearchInput
				className="h-9 rounded-lg pl-9 text-base sm:text-[13px]"
				placeholder={label}
				aria-label={label}
				value={value}
				onChange={(e) => onChange(e.target.value)}
			/>
		</div>
	);
}
export function DirectoryPages({
	offset,
	setOffset,
	limit,
	hasMore,
	loading,
	label,
}: {
	offset: number;
	setOffset: (offset: number) => void;
	limit: number;
	hasMore?: boolean;
	loading: boolean;
	label: string;
}) {
	if (!offset && !hasMore) {
		return null;
	}
	return (
		<nav
			aria-label={label}
			className="flex items-center justify-between border-t py-2"
		>
			<Button
				variant="ghost"
				size="sm"
				disabled={!offset || loading}
				onClick={() => setOffset(Math.max(0, offset - limit))}
			>
				Previous
			</Button>
			<span className="text-xs tabular-nums text-muted-foreground">
				Page {Math.floor(offset / limit) + 1}
			</span>
			<Button
				variant="ghost"
				size="sm"
				disabled={!hasMore || loading}
				onClick={() => setOffset(offset + limit)}
			>
				Next
			</Button>
		</nav>
	);
}
export function DirectoryError({
	name,
	retry,
}: {
	name: string;
	retry: () => void;
}) {
	return (
		<div
			role="alert"
			className="flex items-center justify-center gap-3 py-10 text-sm"
		>
			Could not load {name}.
			<Button size="sm" variant="outline" onClick={retry}>
				Try again
			</Button>
		</div>
	);
}
