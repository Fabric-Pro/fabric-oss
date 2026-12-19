"use client";

import type { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { UsersIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import type { ReportScope } from "../lib/report-filters";
import { browserTimeZone, todayInZone } from "../lib/zoned-time";

type ProjectContext = Extract<ReportScope, { kind: "project" }>;
type Access = Awaited<
	ReturnType<typeof orpcClient.timeTracking.peerAccess.list>
>["requests"][number];
type Change =
	| { type: "request"; ownerId: string }
	| { type: "approve"; id: string; allowExport: boolean; fromDate: string }
	| { type: "deny" | "revoke"; id: string };

export function TimeAccessDialog({ context }: { context: ProjectContext }) {
	const [open, setOpen] = useState(false);
	const t = useTranslations("timeTracking.peerAccess");
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					size="sm"
					variant="outline"
					type="button"
					aria-label={t("manage")}
				>
					<UsersIcon aria-hidden="true" />
					{t("title")}
				</Button>
			</DialogTrigger>
			<DialogContent className="max-h-[85dvh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{t("title")}</DialogTitle>
					<DialogDescription>{t("hint")}</DialogDescription>
				</DialogHeader>
				{open && <AccessList context={context} />}
			</DialogContent>
		</Dialog>
	);
}

function AccessList({
	context: { organizationId, projectId, actorId },
}: {
	context: ProjectContext;
}) {
	const t = useTranslations("timeTracking.peerAccess");
	const [ownerId, setOwnerId] = useState("");
	const [search, setSearch] = useState("");
	const [candidateCursor, setCandidateCursor] = useState<string>();
	const [cursors, setCursors] = useState<string[]>([]);
	const cursor = cursors.at(-1);
	const api = orpc.timeTracking.peerAccess;
	const client = useQueryClient();
	const identity = { organizationId, projectId };
	const requestOptions = api.list.queryOptions({
		input: { ...identity, ...(cursor ? { cursor } : {}) },
	});
	const requests = useQuery({
		...requestOptions,
		queryKey: [...requestOptions.queryKey, { viewer: actorId }],
		gcTime: 0,
		staleTime: 0,
		retry: false,
	});
	const rosterOptions = api.candidates.queryOptions({
		input: {
			...identity,
			search: search.trim() || undefined,
			cursor: candidateCursor,
		},
	});
	const roster = useQuery({
		...rosterOptions,
		queryKey: [...rosterOptions.queryKey, { viewer: actorId }],
		enabled: requests.isSuccess && requests.data.actorId === actorId,
		gcTime: 0,
		retry: false,
	});
	const write = useMutation({
		mutationFn: (args: Change) => {
			if (args.type === "request") {
				return api.request.call({ ...identity, ownerId: args.ownerId });
			}
			if (args.type === "revoke") {
				return api.revoke.call({ ...identity, id: args.id });
			}
			return api.decide.call({
				...identity,
				id: args.id,
				decision: args.type === "approve" ? "approve" : "deny",
				...(args.type === "approve"
					? { allowExport: args.allowExport, fromDate: args.fromDate }
					: {}),
			});
		},
		onSuccess: async () => {
			setOwnerId("");
			setCursors([]);
			await Promise.all([
				client.invalidateQueries({ queryKey: api.list.key() }),
				client.resetQueries({
					queryKey: orpc.timeTracking.accessibleReport.key(),
				}),
			]);
		},
		onError: () => client.invalidateQueries({ queryKey: api.list.key() }),
	});
	if (requests.isPending || requests.isFetching) {
		return <output>{t("loading")}</output>;
	}
	if (requests.isError || requests.data.actorId !== actorId) {
		return <p role="alert">{t("unavailable")}</p>;
	}
	const members = (
		roster.isFetching || roster.isError ? undefined : roster.data
	)?.people.filter(
		(m) =>
			m.id !== actorId &&
			!requests.data.requests.some(
				(r) => r.viewerId === actorId && r.ownerId === m.id,
			),
	);
	return (
		<div className="space-y-4">
			{roster.isError ? (
				<output className="text-muted-foreground text-sm">
					{t("rosterUnavailable")}
				</output>
			) : (
				<div className="flex flex-wrap items-center gap-2">
					<Input
						aria-label={t("search")}
						placeholder={t("search")}
						maxLength={100}
						value={search}
						onChange={(e) => {
							setSearch(e.target.value);
							setCandidateCursor(undefined);
							setOwnerId("");
						}}
					/>
					<Select value={ownerId} onValueChange={setOwnerId}>
						<SelectTrigger
							className="min-w-36 flex-1"
							aria-label={t("person")}
							disabled={!members?.length}
						>
							<SelectValue placeholder={t("person")} />
						</SelectTrigger>
						<SelectContent>
							{members?.map((m) => (
								<SelectItem value={m.id} key={m.id}>
									{m.name ?? t("member")}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={
							!members?.some((m) => m.id === ownerId) ||
							write.isPending
						}
						onClick={() =>
							write.mutate({ type: "request", ownerId })
						}
					>
						{t("request")}
					</Button>
					<output
						className={
							roster.isSuccess &&
							!roster.isFetching &&
							!members?.length
								? "w-full text-muted-foreground text-sm"
								: "sr-only"
						}
					>
						{roster.isFetching
							? t("findingCandidates")
							: roster.isSuccess && !members?.length
								? t("noCandidates")
								: null}
					</output>
					{roster.data?.nextCursor && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => {
								setCandidateCursor(
									roster.data.nextCursor ?? undefined,
								);
								setOwnerId("");
							}}
						>
							{t("morePeople")}
						</Button>
					)}
					{candidateCursor && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => {
								setCandidateCursor(undefined);
								setOwnerId("");
							}}
						>
							{t("firstPeople")}
						</Button>
					)}
				</div>
			)}
			{requests.data.requests.length === 0 ? (
				<p className="text-sm text-muted-foreground">{t("empty")}</p>
			) : (
				<ul className="divide-y divide-border">
					{requests.data.requests.map((r) => (
						<AccessRow
							key={r.id}
							record={r}
							actor={actorId}
							pending={write.isPending}
							change={write.mutate}
						/>
					))}
				</ul>
			)}
			{(cursor || requests.data.nextCursor) && (
				<div className="flex gap-2">
					<Button
						variant="outline"
						size="sm"
						disabled={!cursor}
						onClick={() => setCursors(cursors.slice(0, -1))}
					>
						{t("previous")}
					</Button>
					<Button
						variant="outline"
						size="sm"
						disabled={!requests.data.nextCursor}
						onClick={() => {
							const next = requests.data.nextCursor;
							if (next) {
								setCursors([...cursors, next]);
							}
						}}
					>
						{t("next")}
					</Button>
				</div>
			)}
			{write.isError && (
				<p className="text-sm text-destructive" role="alert">
					{t("failed")}
				</p>
			)}
		</div>
	);
}

function AccessRow({
	record: r,
	actor,
	pending,
	change,
}: {
	record: Access;
	actor: string;
	pending: boolean;
	change: (args: Change) => void;
}) {
	const t = useTranslations("timeTracking.peerAccess");
	const id = useId();
	const [allowExport, setExport] = useState(false);
	const [date, setDate] = useState(() => todayInZone(browserTimeZone()));
	const owner = actor === r.ownerId;
	const memberDescription = `${id}-member`;
	if (r.status === "inactive") {
		return (
			<li className="space-y-2 py-3">
				<p
					id={memberDescription}
					className="break-words font-medium text-sm"
				>
					{(owner ? r.viewerName : r.ownerName) ?? t("member")}
				</p>
				<p className="text-muted-foreground text-sm">
					{t("inactiveHint")}
				</p>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					aria-describedby={memberDescription}
					disabled={pending}
					onClick={() => change({ type: "revoke", id: r.id })}
				>
					{t("endAccess")}
				</Button>
			</li>
		);
	}
	const descriptionKey =
		r.status === "pending"
			? owner
				? "incomingRequest"
				: "outgoingRequest"
			: owner
				? "outgoingData"
				: "incomingData";
	return (
		<li className="space-y-2 py-3">
			<p
				id={memberDescription}
				className="break-words font-medium text-sm"
			>
				{t(descriptionKey, {
					name: (owner ? r.viewerName : r.ownerName) ?? t("member"),
				})}
			</p>
			{r.status === "pending" && owner ? (
				<>
					<p className="text-muted-foreground text-sm">
						{t("consentHint")}
					</p>
					<Label htmlFor={id}>{t("from")}</Label>
					<Input
						type="date"
						aria-describedby={memberDescription}
						id={id}
						value={date}
						required
						onChange={(e) => setDate(e.target.value)}
					/>
					<label
						className="flex gap-2 items-center text-sm"
						htmlFor={`${id}-check`}
					>
						<Checkbox
							id={`${id}-check`}
							aria-describedby={memberDescription}
							checked={allowExport}
							onCheckedChange={(v) => setExport(v === true)}
						/>
						{t("allowExport")}
					</label>
					<div className="flex flex-wrap gap-2">
						<Button
							variant="outline"
							size="sm"
							aria-describedby={memberDescription}
							disabled={pending || !date}
							onClick={() =>
								change({
									type: "approve",
									id: r.id,
									allowExport,
									fromDate: date,
								})
							}
						>
							{t("approve")}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							aria-describedby={memberDescription}
							disabled={pending}
							onClick={() => change({ type: "deny", id: r.id })}
						>
							{t("deny")}
						</Button>
					</div>
				</>
			) : (
				<>
					<p className="text-muted-foreground text-sm">
						{r.status === "pending"
							? t("waiting")
							: t(r.allowExport ? "exportFrom" : "viewFrom", {
									date: r.fromDate ?? "",
								})}
					</p>
					<Button
						size="sm"
						variant="ghost"
						aria-describedby={memberDescription}
						disabled={pending}
						onClick={() => change({ type: "revoke", id: r.id })}
					>
						{t(r.status === "pending" ? "cancel" : "revoke")}
					</Button>
				</>
			)}
		</li>
	);
}
