"use client";

/**
 * PhaseIndicator Component
 *
 * Displays the current execution phase with appropriate icon and label.
 */

import {
	BrainCircuit,
	CheckCircle2,
	Clock,
	HelpCircle,
	ListTree,
	Loader2,
	RefreshCw,
	Search,
	XCircle,
	Zap,
} from "lucide-react";

interface PhaseInfo {
	label: string;
	icon: React.ReactNode;
}

const PHASE_INFO: Record<string, PhaseInfo> = {
	planning: {
		label: "Creating task plan...",
		icon: <ListTree className="h-3.5 w-3.5" />,
	},
	executing: {
		label: "Working on the plan…",
		icon: <Zap className="h-3.5 w-3.5 text-highlight" />,
	},
	executing_tool: {
		label: "Using a tool…",
		icon: <Zap className="h-3.5 w-3.5 text-highlight" />,
	},
	thinking: {
		label: "Thinking…",
		icon: <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />,
	},
	iterating: {
		label: "Working...",
		icon: <Zap className="h-3.5 w-3.5 text-highlight" />,
	},
	synthesizing: {
		label: "Summarizing findings...",
		icon: (
			<Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin text-success" />
		),
	},
	reflecting: {
		label: "Checking the answer…",
		icon: <RefreshCw className="h-3.5 w-3.5 text-success" />,
	},
	awaiting_approval: {
		label: "Waiting for approval...",
		icon: <Clock className="h-3.5 w-3.5" />,
	},
	// Deep Research phases
	analyzing_complexity: {
		label: "Understanding your question...",
		icon: <BrainCircuit className="h-3.5 w-3.5" />,
	},
	awaiting_clarification: {
		label: "Need your input...",
		icon: <HelpCircle className="h-3.5 w-3.5" />,
	},
	decomposing: {
		label: "Planning research approach...",
		icon: <ListTree className="h-3.5 w-3.5" />,
	},
	executing_subagents: {
		label: "Researching...",
		icon: <Search className="h-3.5 w-3.5" />,
	},
	aggregating: {
		label: "Synthesizing findings...",
		icon: (
			<Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin text-success" />
		),
	},
	evaluating: {
		label: "Checking completeness...",
		icon: <CheckCircle2 className="h-3.5 w-3.5 text-success" />,
	},
	complete: {
		label: "Complete",
		icon: <CheckCircle2 className="h-3.5 w-3.5 text-success" />,
	},
	error: {
		label: "Connection error",
		icon: <XCircle className="h-3.5 w-3.5 text-destructive" />,
	},
};

const DEFAULT_PHASE_INFO: PhaseInfo = {
	label: "Processing...",
	icon: <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />,
};

// Keep the status steady through internal startup events. Preserve real
// progress, including tool names, approval requests and research phases.
const startup = new Set([
	"Routing to agent...",
	"Preparing workspace and context...",
	"Checking request details...",
	"Starting iterative execution...",
	"Analyzing request...",
]);

const readingLabels = new Map([
	["Calling search_fabric_context...", "Searching your sources…"],
	["Calling project_rag_query...", "Checking project sources…"],
	["Calling workspace_rag_query...", "Searching workspace files…"],
	["Calling search_company_context...", "Searching company sources…"],
]);

function progressLabel(phase: string, message: string) {
	if (phase === "executing_tool" || phase === "iterating") {
		return readingLabels.get(message) ?? message;
	}
	if (
		phase === "thinking" &&
		/^Processing results \(iteration \d+\)\.\.\.$/.test(message)
	) {
		return "Reviewing results…";
	}
	return message;
}

interface PhaseIndicatorProps {
	phase: string;
	/** Custom message from workflow progress - overrides generic phase label */
	message?: string;
}

export function PhaseIndicator({ phase, message }: PhaseIndicatorProps) {
	const preparing =
		(phase === "routing" ||
			phase === "iterating" ||
			phase === "thinking") &&
		(message ? startup.has(message) : phase === "routing");
	const phaseInfo =
		PHASE_INFO[preparing ? "thinking" : phase] ?? DEFAULT_PHASE_INFO;
	const isErrorPhase = phase === "error";
	// Use progress message if available, otherwise fall back to generic phase label
	const displayLabel = preparing
		? phaseInfo.label
		: message
			? progressLabel(phase, message)
			: phaseInfo.label;

	return (
		<span
			className={`text-sm font-medium flex items-center gap-2 ${
				isErrorPhase ? "text-destructive" : "text-muted-foreground"
			}`}
		>
			{phaseInfo.icon}
			{displayLabel}
		</span>
	);
}
