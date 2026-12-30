"use client";

import { useTemplateAccess } from "@saas/shared/components/DirectoryControls";
import { Spinner } from "@shared/components/Spinner";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@ui/components/card";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { Switch } from "@ui/components/switch";
import { Textarea } from "@ui/components/textarea";
import {
	ArrowLeftIcon,
	PlayIcon,
	PlusIcon,
	SaveIcon,
	TrashIcon,
	XIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ExecuteTemplateDialog } from "./ExecuteTemplateDialog";

type TemplateParameter = {
	name: string;
	type: "string" | "number" | "boolean" | "url" | "selector" | "json";
	description?: string;
	required: boolean;
	defaultValue?: unknown;
};

type Props = {
	templateId?: string;
	organizationId?: string;
};

export function TemplateEditor({ templateId, organizationId }: Props) {
	const router = useRouter();
	const { basePath, ready, canManage } = useTemplateAccess(
		"automation",
		organizationId,
	);
	const queryClient = useQueryClient();
	const isNew = !templateId;

	// Form state
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [category, setCategory] = useState("");
	const [tags, setTags] = useState<string[]>([]);
	const [tagInput, setTagInput] = useState("");
	const [isPublic, setIsPublic] = useState(false);
	const [parameters, setParameters] = useState<TemplateParameter[]>([]);
	const [startUrl, setStartUrl] = useState("");
	const [executeDialogOpen, setExecuteDialogOpen] = useState(false);

	// Fetch existing template
	const {
		data: templateData,
		isLoading,
		error,
		refetch,
	} = useQuery(
		orpc.automationTemplates.get.queryOptions({
			enabled: ready && !isNew,
			refetchOnWindowFocus: false,
			input: { id: templateId ?? "", organizationId },
		}),
	);

	// Populate form when template loads
	useEffect(() => {
		if (templateData?.template) {
			const t = templateData.template;
			setName(t.name);
			setDescription(t.description ?? "");
			setCategory(t.category ?? "");
			setTags(t.tags ?? []);
			setIsPublic(t.isPublic);
			setParameters((t.parameters as TemplateParameter[]) ?? []);
		}
	}, [templateData]);

	// Create mutation
	const createMutation = useMutation(
		orpc.automationTemplates.create.mutationOptions({
			onSuccess: (data) => {
				toast.success("Template created", {
					position: "bottom-center",
					duration: 2500,
				});
				queryClient.invalidateQueries({
					queryKey: orpc.automationTemplates.key(),
				});
				router.push(
					`${basePath}/automation-templates/${data.template.id}`,
				);
			},
			onError: (error) => {
				toast.error("Failed to create template", {
					description: error.message,
				});
			},
		}),
	);

	// Update mutation
	const updateMutation = useMutation(
		orpc.automationTemplates.update.mutationOptions({
			onSuccess: () => {
				toast.success("Template updated", {
					position: "bottom-center",
					duration: 2500,
				});
				queryClient.invalidateQueries({
					queryKey: orpc.automationTemplates.key(),
				});
			},
			onError: (error) => {
				toast.error("Failed to update template", {
					description: error.message,
				});
			},
		}),
	);

	const steps = templateData?.template.workflowSteps;
	const hasSteps = Array.isArray(steps) && steps.length > 0;
	const readOnly = !canManage || (!isNew && templateData?.canEdit !== true);
	const handleSave = () => {
		if (readOnly) {
			return;
		}
		const url = startUrl.trim();
		if (!hasSteps && url) {
			try {
				const parsed = new URL(url);
				if (
					!["http:", "https:"].includes(parsed.protocol) ||
					parsed.username ||
					parsed.password
				) {
					throw new Error();
				}
			} catch {
				toast.error(
					"Enter an HTTP or HTTPS address without credentials.",
				);
				return;
			}
		}
		const workflowSteps = url
			? [
					{
						id: "start",
						type: "navigate" as const,
						name: "Open page",
						config: { url },
						onError: "stop" as const,
						maxRetries: 0,
					},
				]
			: [];

		if (isNew) {
			createMutation.mutate({
				name,
				description: description || undefined,
				category: category || undefined,
				tags,
				isPublic,
				parameters,
				workflowSteps,
				organizationId,
			});
		} else {
			updateMutation.mutate({
				// biome-ignore lint/style/noNonNullAssertion: templateId is guaranteed in edit mode
				id: templateId!,
				name,
				description,
				category,
				tags,
				isPublic,
				parameters,
				organizationId,
				...(!hasSteps && url ? { workflowSteps } : {}),
				incrementVersion: true,
			});
		}
	};

	const addTag = () => {
		if (tagInput && !tags.includes(tagInput)) {
			setTags([...tags, tagInput]);
			setTagInput("");
		}
	};

	const removeTag = (tag: string) => {
		setTags(tags.filter((t) => t !== tag));
	};

	const addParameter = () => {
		setParameters([
			...parameters,
			{ name: "", type: "string", required: true },
		]);
	};

	const updateParameter = (
		index: number,
		updates: Partial<TemplateParameter>,
	) => {
		const newParams = [...parameters];
		newParams[index] = { ...newParams[index], ...updates };
		setParameters(newParams);
	};

	const removeParameter = (index: number) => {
		setParameters(parameters.filter((_, i) => i !== index));
	};

	if (!ready || (!isNew && isLoading)) {
		return (
			<div className="flex items-center justify-center py-12">
				<Spinner />
			</div>
		);
	}

	if (isNew && !canManage) {
		return (
			<div className="space-y-3 py-8 text-sm">
				<h1 className="font-semibold text-xl">Automation templates</h1>
				<p>
					Ask an organization admin to create a template for your
					team.
				</p>
				<Button
					variant="outline"
					onClick={() =>
						router.push(`${basePath}/automation-templates`)
					}
				>
					Back to templates
				</Button>
			</div>
		);
	}
	if (!isNew && (error || !templateData)) {
		return (
			<div role="alert" className="py-10 text-sm">
				Could not open this template.{" "}
				<Button variant="outline" onClick={() => void refetch()}>
					Try again
				</Button>
			</div>
		);
	}
	const isSaving = createMutation.isPending || updateMutation.isPending;

	return (
		<div className="space-y-6">
			{/* Header */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-4">
					<Button
						variant="ghost"
						size="icon"
						aria-label="Back to templates"
						onClick={() =>
							router.push(`${basePath}/automation-templates`)
						}
					>
						<ArrowLeftIcon className="h-4 w-4" />
					</Button>
					<h1 className="text-xl font-semibold">
						{isNew
							? "New template"
							: readOnly
								? "Shared template"
								: "Edit template"}
					</h1>
				</div>
				<div className="flex gap-2">
					{canManage && !isNew && hasSteps && (
						<Button
							variant="outline"
							onClick={() => setExecuteDialogOpen(true)}
						>
							<PlayIcon className="h-4 w-4 mr-2" />
							Execute
						</Button>
					)}
					{!readOnly && (
						<Button
							onClick={handleSave}
							disabled={isSaving || !name.trim()}
						>
							{isSaving ? (
								<Spinner className="h-4 w-4 mr-2" />
							) : (
								<SaveIcon className="h-4 w-4 mr-2" />
							)}
							{isNew ? "Create" : "Save"}
						</Button>
					)}
				</div>
			</div>

			<fieldset
				disabled={readOnly}
				className="grid min-w-0 grid-cols-1 lg:grid-cols-3 gap-6"
			>
				{/* Main Form */}
				<div className="lg:col-span-2 space-y-6">
					<Card>
						<CardHeader>
							<CardTitle>Basic Information</CardTitle>
							<CardDescription>
								Template name and description
							</CardDescription>
						</CardHeader>
						<CardContent className="space-y-4">
							<div className="space-y-2">
								<Label htmlFor="name">Name *</Label>
								<Input
									id="name"
									value={name}
									onChange={(e) => setName(e.target.value)}
									placeholder="My Automation Template"
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="description">Description</Label>
								<Textarea
									id="description"
									value={description}
									onChange={(e) =>
										setDescription(e.target.value)
									}
									placeholder="What does this template do?"
									rows={3}
								/>
							</div>
						</CardContent>
					</Card>

					{hasSteps ? (
						<div className="rounded-lg border p-4 text-sm">
							<h2 className="mb-2 font-medium">Browser steps</h2>
							<ol className="list-inside list-decimal">
								{steps.map((step, i) => (
									<li key={i}>
										{step &&
										typeof step === "object" &&
										"type" in step
											? String(step.type)
											: "Step"}
									</li>
								))}
							</ol>
						</div>
					) : (
						<div className="space-y-2 rounded-lg border p-4">
							<Label htmlFor="start-url">Starting page</Label>
							<Input
								id="start-url"
								type="url"
								value={startUrl}
								onChange={(e) => setStartUrl(e.target.value)}
								placeholder="https://example.com"
							/>
							<p className="text-[13px] text-muted-foreground">
								The browser opens this page when you run the
								template. Leave it blank to save a draft.
							</p>
						</div>
					)}
					{/* Parameters */}
					<Card>
						<CardHeader>
							<CardTitle>Parameters</CardTitle>
							<CardDescription>
								Define configurable parameters for this template
							</CardDescription>
						</CardHeader>
						<CardContent className="space-y-4">
							{parameters.map((param, index) => (
								<div
									key={index}
									className="flex gap-2 items-start p-3 border rounded-lg"
								>
									<div className="flex-1 grid grid-cols-2 gap-2">
										<Input
											aria-label="Parameter name"
											placeholder="Parameter name"
											value={param.name}
											onChange={(e) =>
												updateParameter(index, {
													name: e.target.value,
												})
											}
										/>
										<select
											aria-label="Parameter type"
											className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
											value={param.type}
											onChange={(e) =>
												updateParameter(index, {
													type: e.target
														.value as TemplateParameter["type"],
												})
											}
										>
											<option value="string">
												String
											</option>
											<option value="number">
												Number
											</option>
											<option value="boolean">
												Boolean
											</option>
											<option value="url">URL</option>
											<option value="selector">
												Selector
											</option>
											<option value="json">JSON</option>
										</select>
										<Input
											aria-label="Parameter description"
											placeholder="Description"
											value={param.description ?? ""}
											onChange={(e) =>
												updateParameter(index, {
													description: e.target.value,
												})
											}
											className="col-span-2"
										/>
									</div>
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Remove parameter ${index + 1}`}
										onClick={() => removeParameter(index)}
									>
										<TrashIcon className="h-4 w-4 text-destructive" />
									</Button>
								</div>
							))}
							<Button variant="outline" onClick={addParameter}>
								<PlusIcon className="h-4 w-4 mr-2" />
								Add Parameter
							</Button>
						</CardContent>
					</Card>
				</div>

				{/* Sidebar */}
				<div className="space-y-6">
					<Card>
						<CardHeader>
							<CardTitle>Settings</CardTitle>
						</CardHeader>
						<CardContent className="space-y-4">
							<div className="space-y-2">
								<Label htmlFor="category">Category</Label>
								<Input
									id="category"
									value={category}
									onChange={(e) =>
										setCategory(e.target.value)
									}
									placeholder="e.g., data-extraction"
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="tag-input">Tags</Label>
								<div className="flex gap-2">
									<Input
										value={tagInput}
										onChange={(e) =>
											setTagInput(e.target.value)
										}
										id="tag-input"
										placeholder="Add tag"
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												e.preventDefault();
												addTag();
											}
										}}
									/>
									<Button
										variant="outline"
										size="icon"
										aria-label="Add tag"
										onClick={addTag}
									>
										<PlusIcon className="h-4 w-4" />
									</Button>
								</div>
								{tags.length > 0 && (
									<div className="flex flex-wrap gap-1 mt-2">
										{tags.map((tag) => (
											<Badge
												key={tag}
												variant="secondary"
												className="gap-1"
											>
												{tag}
												<button
													type="button"
													aria-label={`Remove tag ${tag}`}
													onClick={() =>
														removeTag(tag)
													}
												>
													<XIcon className="h-3 w-3" />
												</button>
											</Badge>
										))}
									</div>
								)}
							</div>
							<div className="flex items-center justify-between pt-4 border-t">
								<Label htmlFor="public">
									Share with organization
								</Label>
								<Switch
									id="public"
									checked={isPublic}
									onCheckedChange={setIsPublic}
								/>
							</div>
						</CardContent>
					</Card>
				</div>
			</fieldset>

			{/* Execute Dialog */}
			{!isNew && templateData?.template && (
				<ExecuteTemplateDialog
					template={templateData.template as any}
					open={executeDialogOpen}
					onOpenChange={setExecuteDialogOpen}
					organizationId={organizationId}
				/>
			)}
		</div>
	);
}
