"use client";

import { ORPCError } from "@orpc/client";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Card } from "@ui/components/card";
import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatTimestamp } from "../lib/parlume-format";
import { ALLOWANCE_QUERY_KEY, SESSIONS_QUERY_KEY } from "../lib/query-keys";

function errorMessage(error: unknown, fallback: string): string {
	return error instanceof ORPCError && error.message
		? error.message
		: fallback;
}

function loadFailure(error: unknown): string {
	if (error instanceof ORPCError && error.code === "NOT_FOUND") {
		return "This link does not exist in this project, or it is no longer valid.";
	}
	if (error instanceof ORPCError && error.code === "FORBIDDEN") {
		return errorMessage(
			error,
			"Only a project Editor or Admin who is in this meeting can allow attendees.",
		);
	}
	return "Could not load this link. Try refreshing.";
}

/**
 * The page a link in Parlume's departure notice opens: a project editor who
 * was in the meeting allows one participant Parlume could not confirm, for
 * that meeting only. Nothing about the participant shows until Fabric has
 * checked that the visitor may allow them, and opening the page changes
 * nothing: only the button does.
 */
export function ParlumeAllowancePage({
	projectId,
	token,
	projectBasePath,
}: {
	projectId: string;
	token: string;
	/** `/app/{org}/projects/{id}`, where the Parlume page lives. */
	projectBasePath: string;
}) {
	const queryClient = useQueryClient();
	const [error, setError] = useState<string | null>(null);
	const [granting, setGranting] = useState(false);
	const allowanceQuery = useQuery({
		queryKey: [ALLOWANCE_QUERY_KEY, projectId, token],
		queryFn: () =>
			orpcClient.projects.parlume.allowance({ projectId, token }),
		retry: false,
	});

	const grant = async () => {
		setError(null);
		setGranting(true);
		try {
			await orpcClient.projects.parlume.grantAllowance({
				projectId,
				token,
			});
			await queryClient.invalidateQueries({
				queryKey: [SESSIONS_QUERY_KEY, projectId],
			});
		} catch (grantError) {
			setError(
				errorMessage(
					grantError,
					"Fabric could not allow this participant. Try again.",
				),
			);
		} finally {
			await allowanceQuery.refetch();
			setGranting(false);
		}
	};

	if (allowanceQuery.isLoading) {
		return (
			<output className="block text-sm text-muted-foreground">
				Loading…
			</output>
		);
	}
	if (!allowanceQuery.data) {
		return (
			<p role="alert" className="text-sm text-destructive">
				{loadFailure(allowanceQuery.error)}
			</p>
		);
	}

	const {
		participantName: name,
		status,
		grantedByName,
		expiresAt,
	} = allowanceQuery.data;

	return (
		<div className="max-w-2xl space-y-6">
			<header className="space-y-2.5">
				<p className="app-editorial-label">Meeting participant</p>
				<h1 className="font-serif text-3xl font-normal leading-tight">
					{status === "granted"
						? `${name} is allowed in this meeting`
						: status === "expired"
							? "This link has expired"
							: `Allow ${name} in this meeting?`}
				</h1>
			</header>

			<Card className="space-y-4 p-6">
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				{status === "granted" ? (
					<p className="text-sm">
						{grantedByName
							? `${grantedByName} allowed ${name} for this meeting.`
							: `${name} was allowed for this meeting.`}{" "}
						Parlume rejoins the meeting and says in its chat who
						allowed it.
					</p>
				) : status === "expired" ? (
					<p className="text-sm text-muted-foreground">
						Nothing was allowed. If {name} is still in the meeting
						when Parlume is invited again, Parlume posts a new link.
					</p>
				) : (
					<div className="space-y-3">
						<p className="text-sm">
							Parlume will rejoin the meeting and answer with{" "}
							{name} present, for this meeting only. This does not
							give {name} access to Fabric or to this project. The
							meeting chat will show that you allowed it.
						</p>
						<p className="text-sm text-muted-foreground">
							This link can be used once, until{" "}
							<time dateTime={new Date(expiresAt).toISOString()}>
								{formatTimestamp(expiresAt)}
							</time>
							.
						</p>
						<Button
							type="button"
							disabled={granting}
							onClick={grant}
						>
							<CheckIcon aria-hidden="true" />
							Allow for this meeting
						</Button>
					</div>
				)}
			</Card>

			<Link
				href={`${projectBasePath}/parlume`}
				className="text-sm text-primary underline-offset-4 hover:underline"
			>
				Back to Parlume
			</Link>
		</div>
	);
}
