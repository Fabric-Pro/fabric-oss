"use client";

import { useSession } from "@saas/auth/hooks/use-session";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@ui/components/dialog";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	ChevronRightIcon,
	GitBranchIcon,
	GithubIcon,
	GitlabIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { SetupLink, useSetupConnections } from "./OnboardingConnections";
import { SetupArtwork } from "./SetupArtwork";
import { SetupModels } from "./SetupModels";

function Loading() {
	const t = useTranslations("onboarding.setup");
	return <output>{t("checking")}</output>;
}
const RepositoryImportForm = dynamic(
	() =>
		import("@saas/projects/components/RepositoryImportForm").then(
			(m) => m.RepositoryImportForm,
		),
	{ loading: Loading },
);

const hosts = [
	{ key: "GITHUB", name: "GitHub", icon: GithubIcon },
	{ key: "GITLAB", name: "GitLab", icon: GitlabIcon },
	{ key: "AZURE_DEVOPS", name: "Azure DevOps", icon: GitBranchIcon },
] as const;
type Host = (typeof hosts)[number]["key"];
const steps = [
	"welcome",
	"host",
	"repository",
	"tickets",
	"model",
	"review",
] as const;
type Step = (typeof steps)[number];
type Actions = { onStartTour: () => void; onDismiss: () => void };

export function WorkspaceSetup({
	fallback,
	...actions
}: Actions & { fallback: ReactNode }) {
	const { organizationId, userRole, isGuest, isResolvingOrganization } =
		useOrganizationContext();
	const { user } = useSession();
	if (isResolvingOrganization) {
		return null;
	}
	if (
		!user ||
		!organizationId ||
		!userRole ||
		userRole === "viewer" ||
		isGuest
	) {
		return fallback;
	}
	return (
		<Setup
			key={`${user.id}:${organizationId}`}
			organizationId={organizationId}
			resumeKey={`workspace-setup:${user.id}:${organizationId}`}
			name={user.name}
			{...actions}
		/>
	);
}

// Keep only a step or a host in the current tab. A repository must be
// selected again after exit so an old preview never implies current access.
function resume(key: string): { step: Step; host: Host | null } {
	try {
		const saved = sessionStorage.getItem(key);
		const host = hosts.find((h) => h.key === saved);
		if (host) {
			return { step: "repository", host: host.key };
		}
		if (saved === "tickets" || saved === "model" || saved === "host") {
			return { step: saved, host: null };
		}
	} catch {
		/* Storage is optional. */
	}
	return { step: "welcome", host: null };
}

function Setup({
	resumeKey,
	organizationId,
	name,
	onStartTour,
	onDismiss,
}: Actions & {
	resumeKey: string;
	organizationId: string;
	name: string | null;
}) {
	const { basePath, organizationName } = useOrganizationContext();
	const t = useTranslations("onboarding.setup");
	const welcome = useTranslations("onboarding.tour.welcome");
	const [initial] = useState(() => resume(resumeKey));
	const [step, setStep] = useState<Step>(initial.step);
	const [host, setHost] = useState<Host | null>(initial.host);
	const [busy, setBusy] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const greeting = name?.trim().split(/\s+/)[0];
	const path: readonly Step[] =
		host || step === "welcome" || step === "host"
			? steps
			: ["welcome", "host", "tickets", "model"];
	const position = path.indexOf(step);
	useEffect(() => {
		try {
			if (step === "welcome") {
				sessionStorage.removeItem(resumeKey);
			} else {
				sessionStorage.setItem(
					resumeKey,
					step === "host" ? "host" : (host ?? step),
				);
			}
		} catch {
			/* Setup still works in a storage-restricted browser. */
		}
	}, [resumeKey, host, step]);
	function finish() {
		try {
			sessionStorage.removeItem(resumeKey);
		} catch {
			/* No saved step. */
		}
		onDismiss();
	}
	const showingForm = step === "repository" || step === "review";
	const locked = busy && showingForm;
	useEffect(() => {
		heading.current?.focus();
	}, [step]);
	function back() {
		if (step === "repository") {
			setHost(null);
		}
		setStep(path[position - 1] ?? "welcome");
	}
	function skipCode() {
		setHost(null);
		setStep("tickets");
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !locked) {
					onDismiss();
				}
			}}
		>
			<DialogContent
				hideCloseButton
				data-workspace-setup=""
				className="flex h-dvh max-h-dvh max-w-none gap-0 overflow-hidden rounded-none border-0 bg-background p-0 text-foreground shadow-none"
			>
				<div className="flex min-w-0 flex-1 flex-col px-5 py-5 sm:px-10 sm:py-8">
					<header className="flex items-center justify-between gap-4">
						<span
							className="workspace-wordmark h-6 w-28 shrink-0 bg-current"
							role="img"
							aria-label="Fabric"
						/>
						<span className="truncate text-sm text-muted-foreground">
							{organizationName}
						</span>
					</header>
					<div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-6 scroll-pb-16">
						<div className="my-auto w-full max-w-xl shrink-0 px-1 pt-1 self-center">
							{step === "welcome" && greeting && (
								<p className="mb-4">
									{t("hello", { name: greeting })}
								</p>
							)}
							<DialogTitle
								ref={heading}
								tabIndex={-1}
								className="text-balance text-3xl font-medium leading-tight tracking-tight outline-none sm:text-4xl"
							>
								{t(step)}
							</DialogTitle>
							<DialogDescription className="mt-3 max-w-md text-pretty text-base leading-relaxed">
								{t(`${step}Hint`)}
							</DialogDescription>
							<div
								className={
									step === "review"
										? "mt-3 space-y-4"
										: "mt-7 space-y-4"
								}
							>
								{step === "welcome" && (
									<Button
										className="min-w-40"
										size="lg"
										onClick={() => setStep("host")}
									>
										{t("begin")}
										<ArrowRightIcon
											aria-hidden
											className="size-4"
										/>
									</Button>
								)}
								{step === "host" && (
									<div className="grid gap-2">
										{hosts.map(
											({ key, name, icon: Icon }) => (
												<Button
													key={key}
													variant="outline"
													className="h-12 justify-start gap-3"
													onClick={() => {
														setHost(key);
														setStep("repository");
													}}
												>
													<Icon
														aria-hidden
														className="size-5"
													/>
													{name}
													<ChevronRightIcon
														aria-hidden
														className="ml-auto size-4 text-muted-foreground"
													/>
												</Button>
											),
										)}
									</div>
								)}
								{host &&
									step !== "welcome" &&
									step !== "host" && (
										<div hidden={!showingForm}>
											{host === "GITLAB" &&
												step === "repository" && (
													<SetupLink
														name={t("gitlab")}
														href={
															basePath +
															"/settings/integrations/providers/GITLAB"
														}
													/>
												)}
											<RepositoryImportForm
												key={host}
												organizationId={organizationId}
												projectsBasePath={`${basePath}/projects`}
												setup={{
													host,
													choosing:
														step === "repository",
													onBusy: setBusy,
													onPreview: () => {
														if (
															step ===
															"repository"
														) {
															setStep("tickets");
														}
													},
													onCreated: finish,
												}}
											/>
										</div>
									)}
								{(step === "host" || step === "repository") && (
									<Button
										variant="ghost"
										disabled={locked}
										onClick={skipCode}
									>
										{t("withoutCode")}
									</Button>
								)}
								{step === "tickets" && (
									<TicketSetup
										organizationId={organizationId}
										next={() => setStep("model")}
									/>
								)}
								{step === "model" && (
									<>
										<SetupModels
											organizationId={organizationId}
										/>
										{host ? (
											<Button
												onClick={() =>
													setStep("review")
												}
											>
												{t("review")}
												<ArrowRightIcon
													className="size-4"
													aria-hidden
												/>
											</Button>
										) : (
											<div className="flex flex-wrap gap-2">
												<Button asChild>
													<Link
														href={
															basePath +
															"/projects/new"
														}
														onClick={finish}
													>
														{t("create")}
													</Link>
												</Button>
												<Button asChild variant="ghost">
													<Link
														href={
															basePath +
															"/agents/fabric-ai"
														}
														onClick={finish}
													>
														{t("stella")}
													</Link>
												</Button>
											</div>
										)}
									</>
								)}
							</div>
						</div>
					</div>
					<footer className="flex flex-wrap items-center justify-between gap-2 pb-6 text-sm sm:pb-2">
						{step === "welcome" ? (
							<Button
								variant="ghost"
								size="sm"
								onClick={onStartTour}
							>
								{welcome("start")}
							</Button>
						) : (
							<Button
								variant="ghost"
								size="sm"
								disabled={locked}
								onClick={back}
							>
								<ArrowLeftIcon className="size-4" aria-hidden />
								{t("back")}
							</Button>
						)}
						{position > 0 && (
							<div
								role="img"
								aria-label={t("step", {
									step: position,
									total: path.length - 1,
								})}
								className="flex gap-1.5"
							>
								{path.slice(1).map((item) => (
									<span
										key={item}
										className={
											path.indexOf(item) <= position
												? "size-2 rounded-full bg-foreground"
												: "size-2 rounded-full bg-muted-foreground/40"
										}
									/>
								))}
							</div>
						)}
						<Button
							variant="ghost"
							size="sm"
							disabled={locked}
							onClick={onDismiss}
						>
							{step === "welcome"
								? welcome("dismiss")
								: t("exit")}
						</Button>
					</footer>
				</div>
				<SetupArtwork level={position} />
			</DialogContent>
		</Dialog>
	);
}

function TicketSetup({
	organizationId,
	next,
}: {
	organizationId: string;
	next: () => void;
}) {
	const t = useTranslations("onboarding.setup");
	const c = useTranslations("onboarding.connections");
	const { options, failedLookups, actions, sources, comments } =
		useSetupConnections(organizationId, "work", { includeAI: false });
	const [work, documents, tools] = options;
	return (
		<>
			<div className="grid gap-1">
				{work?.links.map((link) => (
					<SetupLink showIcon key={link.name} {...link} />
				))}
			</div>
			{(comments.isFetching ||
				actions.isFetching ||
				sources.isFetching) && <Loading />}
			{failedLookups.length > 0 && (
				<p className="text-sm">
					<output>{c("unknown")}</output>{" "}
					<button
						type="button"
						className="underline"
						onClick={() => {
							for (const q of failedLookups) {
								void q.refetch();
							}
						}}
					>
						{c("retryStatus")}
					</button>
				</p>
			)}
			{[documents, tools].map(
				(group) =>
					group && (
						<details key={group.key} className="text-sm">
							<summary className="cursor-pointer py-1 text-muted-foreground">
								{group.label}
							</summary>
							{group.links.map((link) => (
								<SetupLink showIcon key={link.name} {...link} />
							))}
						</details>
					),
			)}
			<Button onClick={next}>
				{t("continue")}
				<ArrowRightIcon className="size-4" aria-hidden />
			</Button>
		</>
	);
}
