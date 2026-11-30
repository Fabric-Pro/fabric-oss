"use client";

import type {
	DashboardDraftKind,
	DashboardPilotStatus,
} from "@repo/api/modules/projects/lib/dashboard-pilot";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@ui/components/card";
import { useEffect, useRef, useState } from "react";

const statusText = {
	disabled: "",
	available:
		"Read the current authorized metrics to preview a private draft.",
	reconnect:
		"Ask the pilot operator to reconnect your dashboard credential through the Credential Manager API.",
	access_removed:
		"Dashboard access was removed. Ask the source owner to restore your dataset access.",
	unavailable:
		"The dashboard source or draft is unavailable. You can try again.",
	empty: "The dashboard has no data for the last 24 hours.",
	ready: "",
} satisfies Record<DashboardPilotStatus["status"], string>;

const draftLabels = {
	summary: "Private summary draft",
	report: "Private report draft",
	requirements: "Proposed requirements draft",
} satisfies Record<DashboardDraftKind, string>;

interface Props {
	projectId: string;
	organizationId: string;
	userId: string;
}

export function ProtectedDashboardContext({
	projectId,
	organizationId,
	userId,
}: Props) {
	const input = { projectId, organizationId };
	const connection = useQuery({
		queryKey: ["protected-dashboard", userId, projectId, organizationId],
		queryFn: () => orpcClient.projects.contexts.dashboardStatus(input),
		gcTime: 0,
		staleTime: 0,
		retry: false,
	});
	const [result, setResult] = useState<DashboardPilotStatus | null>(null);
	const [draftKind, setDraftKind] = useState<DashboardDraftKind>("summary");
	const [pending, setPending] = useState(false);
	const request = useRef(0);

	useEffect(() => {
		return () => {
			request.current += 1;
		};
	}, []);

	useEffect(() => {
		if (connection.isError || connection.data?.status !== "available") {
			request.current += 1;
			setResult((current) =>
				current?.status === "ready" ? null : current,
			);
			setPending(false);
		}
	}, [connection.dataUpdatedAt, connection.isError, connection.data?.status]);

	async function refresh(kind: DashboardDraftKind) {
		const version = ++request.current;
		setResult(null);
		setDraftKind(kind);
		setPending(true);
		try {
			if (connection.data?.status === "reconnect") {
				const current = await connection.refetch();
				if (request.current !== version) {
					return;
				}
				if (current.isError || current.data?.status !== "available") {
					setResult(current.data ?? { status: "unavailable" });
					return;
				}
			}
			const draft = await orpcClient.projects.contexts.dashboardDraft(
				kind === "summary" ? input : { ...input, kind },
			);
			if (request.current === version) {
				setResult(draft);
			}
		} catch {
			if (request.current === version) {
				setResult({ status: "unavailable" });
			}
		} finally {
			if (request.current === version) {
				setPending(false);
			}
		}
	}

	if (
		!connection.data ||
		connection.isError ||
		connection.data.status === "disabled"
	) {
		return null;
	}
	const display =
		connection.data.status === "reconnect"
			? connection.data
			: (result ?? connection.data);
	if (display.status === "disabled") {
		return null;
	}

	return (
		<Card data-onboarding-target="context-protected-dashboard">
			<CardHeader>
				<CardTitle>Protected dashboard</CardTitle>
			</CardHeader>
			<CardContent className="space-y-4">
				<p className="text-sm text-muted-foreground">
					Each draft reads the last 24 hours using your dashboard
					access and stays private to you.
				</p>
				<div role="status" aria-live="polite" aria-busy={pending}>
					{pending ? (
						<p className="text-sm">Reading dashboard metrics…</p>
					) : display.status === "ready" ? (
						<div className="space-y-2">
							<p className="text-sm font-medium">
								{draftLabels[draftKind]}
							</p>
							<p className="text-sm text-muted-foreground">
								Source timestamp{" "}
								<time dateTime={display.asOf}>
									{new Date(display.asOf).toLocaleString()}
								</time>
							</p>
							<p className="whitespace-pre-wrap text-sm">
								{display.draft}
							</p>
						</div>
					) : (
						<p className="text-sm">{statusText[display.status]}</p>
					)}
				</div>
				<div className="flex flex-wrap gap-2">
					<Button
						variant="outline"
						onClick={() => refresh("summary")}
						disabled={pending}
					>
						Draft summary
					</Button>
					<Button
						variant="outline"
						onClick={() => refresh("report")}
						disabled={pending}
					>
						Draft report
					</Button>
					<Button
						variant="outline"
						onClick={() => refresh("requirements")}
						disabled={pending}
					>
						Draft requirements
					</Button>
					{result?.status === "ready" && (
						<Button variant="ghost" onClick={() => setResult(null)}>
							Dismiss
						</Button>
					)}
				</div>
			</CardContent>
		</Card>
	);
}
