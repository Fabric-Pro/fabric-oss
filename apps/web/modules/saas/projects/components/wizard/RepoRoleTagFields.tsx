"use client";

import { Input } from "@ui/components/input";
import { cn } from "@ui/lib";
import { useId } from "react";
import {
	duplicateRoleTags,
	REPOSITORY_DESCRIPTION_MAX,
	ROLE_TAG_MAX,
	repositoryDescriptionError,
	roleTagError,
} from "./role-tags";

interface RepoRoleTagFieldsProps {
	repos: Array<{ key: string; label: string }>;
	tags: Record<string, string>;
	onChange: (key: string, tag: string) => void;
	/** Optional per-repository descriptions (≤200 chars, single line). */
	descriptions?: Record<string, string>;
	onDescriptionChange?: (key: string, description: string) => void;
	/** Tags used by repositories selected in the other providers' pickers. */
	otherTags?: string[];
	/** Repositories already connected: their tag and description are shown read-only. */
	lockedKeys?: Set<string>;
}

function getFieldError(rawTag: string, dupes: Set<string>): string | null {
	const formatErr = roleTagError(rawTag);
	if (formatErr) {
		return formatErr;
	}
	if (dupes.has(rawTag.trim().toLowerCase())) {
		return "Already used by another repository";
	}
	return null;
}

export function hasRoleTagErrors(
	repos: Array<{ key: string }>,
	tags: Record<string, string>,
	otherTags?: string[],
	lockedKeys?: Set<string>,
	descriptions?: Record<string, string>,
): boolean {
	const dupes = duplicateRoleTags([
		...repos.map((r) => tags[r.key]),
		...(otherTags ?? []),
	]);
	return repos.some((r) => {
		if (lockedKeys?.has(r.key)) {
			return false;
		}
		if (getFieldError(tags[r.key] ?? "", dupes) !== null) {
			return true;
		}
		if (
			descriptions &&
			repositoryDescriptionError(descriptions[r.key] ?? "") !== null
		) {
			return true;
		}
		return false;
	});
}

export function RepoRoleTagFields({
	repos,
	tags,
	onChange,
	descriptions,
	onDescriptionChange,
	otherTags,
	lockedKeys,
}: RepoRoleTagFieldsProps) {
	const idPrefix = useId();

	if (repos.length === 0) {
		return null;
	}

	const dupes = duplicateRoleTags([
		...repos.map((r) => tags[r.key]),
		...(otherTags ?? []),
	]);

	return (
		<fieldset className="min-w-0 shrink-0 space-y-2">
			<legend className="text-xs font-medium text-muted-foreground">
				{onDescriptionChange
					? "Role tags and descriptions"
					: "Role tags for selected repositories"}
			</legend>
			<div className="max-h-64 space-y-2 overflow-y-auto rounded-md border bg-muted/30 p-3">
				{repos.map((repo) => {
					const value = tags[repo.key] ?? "";
					const descValue = descriptions?.[repo.key] ?? "";
					const isLocked = lockedKeys?.has(repo.key);
					const error = isLocked ? null : getFieldError(value, dupes);
					const descError =
						isLocked || !onDescriptionChange
							? null
							: repositoryDescriptionError(descValue);
					const errorId = `${idPrefix}-err-${repo.key}`;
					const descErrorId = `${idPrefix}-desc-err-${repo.key}`;
					const hintId = `${idPrefix}-hint-${repo.key}`;
					const describedBy =
						[isLocked ? hintId : null, error ? errorId : null]
							.filter(Boolean)
							.join(" ") || undefined;
					const descDescribedBy =
						[
							isLocked ? hintId : null,
							descError ? descErrorId : null,
						]
							.filter(Boolean)
							.join(" ") || undefined;
					return (
						<div key={repo.key} className="space-y-1">
							<div className="flex items-center justify-between gap-3">
								<span
									className="text-xs font-medium truncate min-w-0 flex-1"
									title={repo.label}
								>
									{repo.label}
								</span>
								<Input
									type="text"
									placeholder={
										isLocked
											? "No tag"
											: "Role tag (e.g. Legacy)"
									}
									aria-label={`Role tag for ${repo.label}`}
									aria-invalid={error ? true : undefined}
									aria-describedby={describedBy}
									readOnly={isLocked}
									className={cn(
										"h-8 text-xs w-48 shrink-0",
										isLocked &&
											"bg-muted text-muted-foreground cursor-default hover:border-input",
									)}
									maxLength={ROLE_TAG_MAX}
									value={value}
									onChange={(e) =>
										onChange(repo.key, e.target.value)
									}
								/>
							</div>
							{error && (
								<p
									id={errorId}
									className="text-xs text-destructive text-right"
								>
									{error}
								</p>
							)}
							{onDescriptionChange && (
								<Input
									type="text"
									placeholder={
										isLocked
											? "No description"
											: "Short description for AI (optional)"
									}
									aria-label={`Description for ${repo.label}`}
									aria-invalid={descError ? true : undefined}
									aria-describedby={descDescribedBy}
									readOnly={isLocked}
									className={cn(
										"h-8 text-xs",
										isLocked &&
											"bg-muted text-muted-foreground cursor-default hover:border-input",
									)}
									maxLength={REPOSITORY_DESCRIPTION_MAX}
									value={descValue}
									onChange={(e) =>
										onDescriptionChange(
											repo.key,
											e.target.value,
										)
									}
								/>
							)}
							{isLocked && (
								<p
									id={hintId}
									className="text-xs text-muted-foreground text-right"
								>
									{onDescriptionChange
										? "Connected. Change the tag and description in Project Settings."
										: "Connected. Change this tag in Project Settings."}
								</p>
							)}
							{descError && (
								<p
									id={descErrorId}
									className="text-xs text-destructive"
								>
									{descError}
								</p>
							)}
						</div>
					);
				})}
			</div>
		</fieldset>
	);
}
