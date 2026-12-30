"use client";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@ui/components/alert-dialog";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { Loader2Icon, SparklesIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

// Schema for node updates (preserves ID, changes config)
interface NodeUpdate {
	nodeId: string;
	newLabel?: string;
	newConfig?: Record<string, unknown>;
}

// Enhanced response supporting both create and modify modes
export interface GeneratedWorkflowResponse {
	action: "replace" | "update" | "append";
	updates?: NodeUpdate[];
	nodes?: Array<{
		id: string;
		type: string;
		position: { x: number; y: number };
		data: {
			label: string;
			config?: Record<string, unknown>;
		};
	}>;
	edges?: Array<{
		id: string;
		source: string;
		target: string;
		sourceHandle?: string;
		targetHandle?: string;
	}>;
	removals?: string[];
	description?: string;
}

// Existing workflow structure for context
interface ExistingWorkflow {
	nodes: Array<{
		id: string;
		type: string;
		position: { x: number; y: number };
		data: Record<string, unknown>;
	}>;
	edges: Array<{
		id: string;
		source: string;
		target: string;
		sourceHandle?: string | null;
		targetHandle?: string | null;
	}>;
}

interface TextToWorkflowProps {
	organizationId?: string | null;
	currentNodes?: ExistingWorkflow["nodes"];
	currentEdges?: ExistingWorkflow["edges"];
	onWorkflowGenerated: (workflow: GeneratedWorkflowResponse) => void;
	/** If true, renders as inline input without popover */
	inline?: boolean;
}

export function TextToWorkflow({
	organizationId,
	currentNodes = [],
	currentEdges = [],
	onWorkflowGenerated,
	inline = false,
}: TextToWorkflowProps) {
	const [open, setOpen] = useState(false);
	const [prompt, setPrompt] = useState("");
	const [isGenerating, setIsGenerating] = useState(false);

	// Determine if we have an existing workflow (excluding placeholder nodes)
	const hasExistingWorkflow = currentNodes.some(
		(n) => n.type !== "add" && n.type !== "empty-action",
	);

	const [pending, setPending] = useState<GeneratedWorkflowResponse | null>(
		null,
	);

	function applyWorkflow(workflow: GeneratedWorkflowResponse) {
		onWorkflowGenerated(workflow);
		setPending(null);
		setPrompt("");
		setOpen(false);
		toast.success("Workflow draft updated");
	}

	const handleGenerate = async () => {
		if (isGenerating) {
			return;
		}
		if (prompt.trim().length > 4000) {
			toast.error("Use 4,000 characters or fewer.");
			return;
		}
		if (!prompt.trim()) {
			toast.error("Please enter a workflow description");
			return;
		}

		if (prompt.trim().length < 10) {
			toast.error(
				"Please provide a more detailed description (at least 10 characters)",
			);
			return;
		}

		setIsGenerating(true);

		try {
			// Build request body - include existing workflow for modify mode
			const requestBody: {
				prompt: string;
				organizationId?: string;
				mode: "create" | "modify";
				existingWorkflow?: {
					nodes: Array<{
						id: string;
						type: string;
						data: { label?: string };
					}>;
					edges: ExistingWorkflow["edges"];
				};
			} = {
				prompt: prompt.trim(),
				organizationId: organizationId ?? undefined,
				mode: hasExistingWorkflow ? "modify" : "create",
			};

			// Include existing workflow context when in modify mode
			if (hasExistingWorkflow) {
				// Filter out placeholder nodes before sending
				const realNodes = currentNodes.filter(
					(n) => n.type !== "add" && n.type !== "empty-action",
				);
				const ids = new Set(realNodes.map((node) => node.id));
				requestBody.existingWorkflow = {
					nodes: realNodes.map(({ id, type, data }) => ({
						id,
						type,
						data: {
							label:
								typeof data.label === "string"
									? data.label
									: undefined,
						},
					})),
					edges: currentEdges
						.filter(
							({ source, target }) =>
								ids.has(source) && ids.has(target),
						)
						.map(
							({
								id,
								source,
								target,
								sourceHandle,
								targetHandle,
							}) => ({
								id,
								source,
								target,
								sourceHandle,
								targetHandle,
							}),
						),
				};
			}

			const response = await fetch("/api/ai/generate-workflow", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify(requestBody),
			});

			if (!response.ok) {
				const error = await response.json();
				throw new Error(error.error || "Failed to generate workflow");
			}

			const workflow: GeneratedWorkflowResponse = await response.json();

			const changesExistingSteps =
				workflow.action === "replace" ||
				(workflow.action === "update" &&
					(workflow.removals?.length ||
						workflow.updates?.some(
							(update) =>
								update.newConfig &&
								Object.keys(update.newConfig).length > 0,
						)));
			if (hasExistingWorkflow && changesExistingSteps) {
				setPending(workflow);
			} else {
				applyWorkflow(workflow);
			}
		} catch (error: unknown) {
			const errorMessage =
				error instanceof Error
					? error.message
					: "Failed to generate workflow";
			console.error("Error generating workflow:", error);
			toast.error(errorMessage);
		} finally {
			setIsGenerating(false);
		}
	};

	const handleKeyPress = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter" && !isGenerating) {
			handleGenerate();
		}
	};

	// The model sees step names and connections only. Give users a chance to
	// reject replacements or config edits before they reach the canvas.
	const review = pending && (
		<AlertDialog
			open
			onOpenChange={(next) => {
				if (!next) {
					setPending(null);
				}
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{pending.action === "replace"
							? "Replace this workflow?"
							: "Apply changes to existing steps?"}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{pending.action === "replace"
							? "This will replace all steps and their settings. "
							: ""}
						AI could see step names and connections only. Check the
						settings before running this workflow.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{pending.action === "update" && (
					<ul className="max-h-48 overflow-auto text-sm">
						{currentNodes.map((node) => {
							const remove = pending.removals?.includes(node.id);
							const fields = Object.keys(
								pending.updates?.find(
									(update) => update.nodeId === node.id,
								)?.newConfig ?? {},
							);
							if (!remove && !fields.length) {
								return null;
							}
							return (
								<li key={node.id} className="break-words py-1">
									<strong>
										{String(node.data.label || node.type)}
									</strong>{" "}
									·{" "}
									{remove ? "Remove step" : fields.join(", ")}
								</li>
							);
						})}
					</ul>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction onClick={() => applyWorkflow(pending)}>
						{pending.action === "replace"
							? "Replace workflow"
							: "Apply changes"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
	// Inline version: the canvas's bottom "Ask AI" bar supplies the frame,
	// this is the borderless prompt and its Generate button inside it.
	if (inline) {
		return (
			<div className="flex min-w-0 flex-1 items-center gap-2">
				{review}
				<input
					id="workflow-prompt-inline"
					aria-label={
						hasExistingWorkflow
							? "Describe changes to your workflow"
							: "Describe your workflow"
					}
					placeholder={
						hasExistingWorkflow
							? "Describe the change and include new values…"
							: "Describe your workflow…"
					}
					value={prompt}
					onChange={(e) => setPrompt(e.target.value)}
					onKeyPress={handleKeyPress}
					disabled={isGenerating}
					// biome-ignore lint/a11y/noAutofocus: the bar opens on an explicit click to type into it
					autoFocus
					className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
				/>
				<Button
					size="sm"
					onClick={handleGenerate}
					disabled={isGenerating || !prompt.trim()}
					className="h-7 gap-1.5"
				>
					{isGenerating ? (
						<>
							<Loader2Icon className="h-4 w-4 motion-safe:animate-spin" />
							Generating...
						</>
					) : (
						<>
							<SparklesIcon className="h-4 w-4" />
							Generate
						</>
					)}
				</Button>
			</div>
		);
	}

	// Popover version for toolbar
	return (
		<Popover open={open} onOpenChange={setOpen}>
			{review}
			<PopoverTrigger asChild>
				<Button
					variant="outline"
					size="sm"
					className="gap-2"
					disabled={isGenerating}
				>
					<SparklesIcon className="h-4 w-4" />
					Generate with AI
				</Button>
			</PopoverTrigger>
			<PopoverContent
				className="w-[calc(100vw-1.5rem)] max-w-[400px]"
				align="end"
			>
				<div className="space-y-4">
					<div className="space-y-2">
						<div className="flex items-center justify-between">
							<Label
								htmlFor="workflow-prompt"
								className="text-sm font-medium"
							>
								{hasExistingWorkflow
									? "Describe changes to your workflow"
									: "Describe your workflow"}
							</Label>
							{open && (
								<Button
									variant="ghost"
									size="icon"
									className="h-6 w-6"
									onClick={() => setOpen(false)}
								>
									<XIcon className="h-4 w-4" />
								</Button>
							)}
						</div>
						<Input
							id="workflow-prompt"
							placeholder={
								hasExistingWorkflow
									? "E.g., Change the email recipient to sales@example.com..."
									: "E.g., Send me an email every time a new ticket is created in Linear..."
							}
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
							onKeyPress={handleKeyPress}
							disabled={isGenerating}
							className="w-full"
						/>
						<p className="text-xs text-muted-foreground">
							{hasExistingWorkflow
								? "Describe what you want to change. AI will update existing nodes when possible."
								: "Describe what you want the workflow to do. AI will generate the nodes and connections."}
						</p>
					</div>

					<div className="flex gap-2">
						<Button
							onClick={handleGenerate}
							disabled={isGenerating || !prompt.trim()}
							className="flex-1 gap-2"
						>
							{isGenerating ? (
								<>
									<Loader2Icon className="h-4 w-4 animate-spin" />
									Generating...
								</>
							) : (
								<>
									<SparklesIcon className="h-4 w-4" />
									Generate Workflow
								</>
							)}
						</Button>
					</div>

					{/* Example prompts - different for create vs modify mode */}
					<div className="space-y-2 border-t pt-3">
						<p className="text-xs font-medium text-muted-foreground">
							Example prompts:
						</p>
						<div className="space-y-1">
							{(hasExistingWorkflow
								? [
										"Change the email recipient to support@example.com",
										"Add a delay of 5 minutes before the notification",
										"Remove the Slack notification step",
										"Update the AI prompt to include more details",
									]
								: [
										"Send me an email when a new Linear ticket is created",
										"Scrape a website and create a summary using AI",
										"Search the web and send results to Slack",
										"Generate a report and save it as a Linear ticket",
									]
							).map((example) => (
								<button
									key={example}
									type="button"
									onClick={() => setPrompt(example)}
									disabled={isGenerating}
									className="text-xs text-left text-primary hover:underline block w-full"
								>
									• {example}
								</button>
							))}
						</div>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
}
