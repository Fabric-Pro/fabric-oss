"use client";

import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { Textarea } from "@ui/components/textarea";
import type { TextSourceForm } from "../hooks/use-text-source-form";

type TextSourceTabContentProps = {
	form: TextSourceForm;
	isLoading: boolean;
};

/** The Text tab body: a title and the pasted content. */
export function TextSourceTabContent({
	form,
	isLoading,
}: TextSourceTabContentProps) {
	const { title, setTitle, content, setContent } = form;

	return (
		<div
			className="space-y-4"
			role="tabpanel"
			id="context-tabpanel-text"
			aria-labelledby="context-tab-text"
		>
			<div>
				<Label htmlFor="text-title">Title</Label>
				<Input
					id="text-title"
					required
					placeholder="e.g. Order review meeting"
					value={title}
					onChange={(e) => setTitle(e.target.value)}
					disabled={isLoading}
					className="mt-2"
				/>
			</div>

			<div>
				<Label htmlFor="text-content">Content</Label>
				<Textarea
					id="text-content"
					required
					placeholder="Paste notes, a transcript or requirements…"
					value={content}
					onChange={(e) => setContent(e.target.value)}
					disabled={isLoading}
					rows={8}
					className="mt-2 resize-y leading-6"
				/>
				<p className="mt-1 text-muted-foreground text-xs tabular-nums">
					{content.length} characters
				</p>
			</div>
		</div>
	);
}
