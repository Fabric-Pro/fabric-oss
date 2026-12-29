"use client";

/**
 * New Project's first choice (specs/2026-10-23-repository-import §6a):
 * the page heading comes first, then the choice. "Start from scratch" shows
 * the creation form it wraps, and "Import from a repository" shows
 * `RepositoryImportForm` in its place. A return from the import's GitHub
 * sign-in (`?import=owner/name`) opens on the import with that repository.
 */

import { Label } from "@ui/components/label";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	Activity,
	lazy,
	type ReactNode,
	Suspense,
	useId,
	useState,
} from "react";

const RepositoryImportForm = lazy(() =>
	import("./RepositoryImportForm").then(({ RepositoryImportForm }) => ({
		default: RepositoryImportForm,
	})),
);

type StartMode = "scratch" | "import";

const MODES: readonly StartMode[] = ["scratch", "import"];

export function NewProjectStart({
	organizationId,
	projectsBasePath,
	children,
}: {
	organizationId: string;
	projectsBasePath: string;
	/** The from-scratch creation form. */
	children: ReactNode;
}) {
	const t = useTranslations("projects.newProjectStart");
	const id = useId();
	const importSource = useSearchParams()?.get("import");
	const [mode, setMode] = useState<StartMode>(
		importSource != null ? "import" : "scratch",
	);

	const [startedImport, setStartedImport] = useState(mode === "import");
	const [startedBrief, setStartedBrief] = useState(mode === "scratch");
	return (
		<div className="flex flex-col gap-5">
			<div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
				<div>
					<h1 className="font-medium text-lg leading-tight">
						{t("heading")}
					</h1>
				</div>
				<p id={`${id}-label`} className="sr-only">
					{t("choiceLabel")}
				</p>
				<RadioGroup
					aria-labelledby={`${id}-label`}
					value={mode}
					onValueChange={(next) => {
						if (next === "scratch") {
							setStartedBrief(true);
						} else {
							setStartedImport(true);
						}
						setMode(next as StartMode);
					}}
					className="flex flex-wrap gap-1 border-b border-border"
				>
					{MODES.map((value) => (
						<Label
							key={value}
							htmlFor={`${id}-${value}`}
							className="flex min-h-10 cursor-pointer items-center border-b-2 border-transparent px-3 text-sm text-muted-foreground hover:text-foreground has-[[data-state=checked]]:border-foreground has-[[data-state=checked]]:text-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring"
						>
							<RadioGroupItem
								className="sr-only"
								id={`${id}-${value}`}
								value={value}
								aria-describedby={`${id}-${value}-hint`}
							/>
							<span className="flex flex-col gap-1">
								<span className="font-medium text-sm">
									{t(`${value}.title`)}
								</span>
								<span
									id={`${id}-${value}-hint`}
									className="sr-only"
								>
									{t(`${value}.description`)}
								</span>
							</span>
						</Label>
					))}
				</RadioGroup>
				<p className="text-sm text-muted-foreground">
					{t(`${mode}.description`)}
				</p>
			</div>
			{startedBrief && (
				<Activity mode={mode === "scratch" ? "visible" : "hidden"}>
					{children}
				</Activity>
			)}
			{startedImport && (
				<div hidden={mode !== "import"}>
					<Suspense
						fallback={
							<output className="mx-auto text-sm text-muted-foreground">
								{t("import.loading")}
							</output>
						}
					>
						<RepositoryImportForm
							active={mode === "import"}
							organizationId={organizationId}
							projectsBasePath={projectsBasePath}
							initialSource={importSource ?? ""}
						/>
					</Suspense>
				</div>
			)}
		</div>
	);
}
