"use client";

import type { ChatEngine } from "@saas/agents/lib/interface-mode-engine";
import { Button } from "@ui/components/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@ui/components/select";
import { Switch } from "@ui/components/switch";
import { MoreHorizontal } from "lucide-react";

const effort = {
	lite: "Fast",
	balanced: "Balanced",
	deep: "Thorough",
	planner: "Plan first",
};

export function StellaChatOptions({
	engine,
	locked,
	busy,
	reasoning,
	onResearchChange,
	onReasoningChange,
}: {
	engine: ChatEngine;
	locked: boolean;
	busy: boolean;
	reasoning: keyof typeof effort;
	onResearchChange: (enabled: boolean) => void;
	onReasoningChange: (reasoning: keyof typeof effort) => void;
}) {
	if (locked && engine === "research") {
		return null;
	}
	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Chat options"
					title="Chat options"
				>
					<MoreHorizontal className="size-4" aria-hidden />
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				className="w-64 space-y-3 p-3"
				aria-label="Chat options"
			>
				{!locked && (
					<div className="flex items-center justify-between gap-2 text-sm font-medium">
						Deep research
						<Switch
							aria-label="Deep research"
							checked={engine === "research"}
							disabled={busy}
							onCheckedChange={onResearchChange}
						/>
					</div>
				)}
				{engine !== "research" && (
					<div className="grid gap-1.5 text-sm font-medium">
						Reasoning
						<Select
							value={
								engine === "orchestrator" &&
								reasoning === "planner"
									? "deep"
									: reasoning
							}
							disabled={busy}
							onValueChange={(value) =>
								onReasoningChange(value as keyof typeof effort)
							}
						>
							<SelectTrigger aria-label="Reasoning">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{Object.entries(effort)
									.filter(
										([key]) =>
											engine !== "orchestrator" ||
											key !== "planner",
									)
									.map(([key, name]) => (
										<SelectItem key={key} value={key}>
											{name}
										</SelectItem>
									))}
							</SelectContent>
						</Select>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
