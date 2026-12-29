"use client";

import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Clipboard, ExternalLink, Zap } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import { toast } from "sonner";

interface Platform {
	id: string;
	name: string;
	baseUrl: string;
	supportsQuerystring?: boolean;
}

// Chat platforms (AI assistants)
const chatPlatforms: Platform[] = [
	{ id: "chatgpt", name: "ChatGPT", baseUrl: "https://chatgpt.com" },
	{ id: "claude", name: "Claude", baseUrl: "https://claude.ai/new" },
	{
		id: "gemini",
		name: "Gemini",
		baseUrl: "https://gemini.google.com/app",
		supportsQuerystring: false,
	},
	{
		id: "perplexity",
		name: "Perplexity",
		baseUrl: "https://www.perplexity.ai",
	},
	{
		id: "copilot",
		name: "Microsoft Copilot",
		baseUrl: "https://copilot.microsoft.com",
		supportsQuerystring: false,
	},
	{
		id: "deepseek",
		name: "DeepSeek",
		baseUrl: "https://chat.deepseek.com",
		supportsQuerystring: false,
	},
	{
		id: "mistral",
		name: "Le Chat (Mistral)",
		baseUrl: "https://chat.mistral.ai/chat",
	},
	{
		id: "huggingface",
		name: "HuggingChat",
		baseUrl: "https://huggingface.co/chat",
	},
	{
		id: "poe",
		name: "Poe",
		baseUrl: "https://poe.com",
		supportsQuerystring: false,
	},
];

// Code platforms (IDEs + code generation tools)
const codePlatforms: Platform[] = [
	{
		id: "cursor",
		name: "Cursor",
		baseUrl: "cursor://anysphere.cursor-deeplink/prompt",
	},
	{ id: "bolt", name: "Bolt", baseUrl: "https://bolt.new" },
	{ id: "v0", name: "v0", baseUrl: "https://v0.dev/chat" },
	{ id: "lovable", name: "Lovable", baseUrl: "https://lovable.dev" },
	{
		id: "github-copilot",
		name: "GitHub Copilot",
		baseUrl: "https://github.com/copilot",
	},
];

function buildUrl(
	platformId: string,
	baseUrl: string,
	promptText: string,
): string {
	const encoded = encodeURIComponent(promptText);

	switch (platformId) {
		case "cursor":
			return `${baseUrl}?text=${encoded}`;
		case "bolt":
			return `${baseUrl}?prompt=${encoded}`;
		case "chatgpt":
			return `${baseUrl}/?q=${encoded}`;
		case "claude":
			return `${baseUrl}?q=${encoded}`;
		case "github-copilot":
			return `${baseUrl}?prompt=${encoded}`;
		case "huggingface":
			return `${baseUrl}/?prompt=${encoded}`;
		case "lovable":
			return `${baseUrl}/?autosubmit=true#prompt=${encoded}`;
		case "mistral":
			return `${baseUrl}?q=${encoded}`;
		case "perplexity":
			return `${baseUrl}/search?q=${encoded}`;
		case "v0":
			return `${baseUrl}?q=${encoded}`;
		default:
			return `${baseUrl}?q=${encoded}`;
	}
}

export function RunPromptButton({ content }: { content: string }) {
	const launcher = useOptionalFabricAgentLauncher();
	const t = useTranslations("promptLibrary");
	const [dialogOpen, setDialogOpen] = useState(false);
	const [activeTab, setActiveTab] = useState<"chat" | "code">("chat");
	const [pendingPlatform, setPendingPlatform] = useState<Platform | null>(
		null,
	);

	const handleRun = useCallback(
		async (platform: Platform) => {
			if (platform.supportsQuerystring === false) {
				try {
					await navigator.clipboard.writeText(content);
				} catch {
					toast.error(
						"Could not copy this prompt. Select and copy the text manually.",
					);
					return;
				}
				setPendingPlatform(platform);
				setDialogOpen(true);
			} else {
				const url = buildUrl(platform.id, platform.baseUrl, content);
				window.open(url, "_blank", "noopener,noreferrer");
			}
		},
		[content],
	);

	const handleOpenPlatform = () => {
		if (pendingPlatform) {
			window.open(
				pendingPlatform.baseUrl,
				"_blank",
				"noopener,noreferrer",
			);
			setDialogOpen(false);
			setPendingPlatform(null);
		}
	};

	const activePlatforms =
		activeTab === "code" ? codePlatforms : chatPlatforms;

	return (
		<>
			{launcher && (
				<Button
					size="sm"
					disabled={!content.trim()}
					onClick={() => launcher.openLauncher({ prompt: content })}
				>
					{t("open")}
				</Button>
			)}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						disabled={!content.trim()}
					>
						<ExternalLink className="size-3.5" aria-hidden />
						{t("otherApps")}
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-52">
					{/* Tab buttons */}
					<div className="p-1">
						<div className="flex gap-1 p-1 bg-muted rounded-md">
							<button
								type="button"
								onClick={() => setActiveTab("chat")}
								className={`flex-1 px-2 py-1 text-xs font-medium rounded transition-colors ${
									activeTab === "chat"
										? "bg-background text-foreground shadow-sm"
										: "text-muted-foreground hover:text-foreground"
								}`}
							>
								Chat
							</button>
							<button
								type="button"
								onClick={() => setActiveTab("code")}
								className={`flex-1 px-2 py-1 text-xs font-medium rounded transition-colors ${
									activeTab === "code"
										? "bg-background text-foreground shadow-sm"
										: "text-muted-foreground hover:text-foreground"
								}`}
							>
								Code
							</button>
						</div>
					</div>
					<DropdownMenuSeparator />
					<div className="max-h-64 overflow-y-auto">
						{activePlatforms.map((platform) => (
							<DropdownMenuItem
								key={platform.id}
								onClick={() => handleRun(platform)}
								className="flex items-center gap-2"
							>
								{platform.supportsQuerystring === false ? (
									<Clipboard className="h-3 w-3 text-muted-foreground" />
								) : (
									<Zap className="h-3 w-3 text-success" />
								)}
								{platform.name}
							</DropdownMenuItem>
						))}
					</div>
				</DropdownMenuContent>
			</DropdownMenu>

			{/* Dialog for platforms that don't support query strings */}
			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Prompt Copied</DialogTitle>
						<DialogDescription>
							The prompt has been copied to your clipboard. Click
							below to open {pendingPlatform?.name} and paste it.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button
							variant="outline"
							onClick={() => setDialogOpen(false)}
						>
							Cancel
						</Button>
						<Button onClick={handleOpenPlatform}>
							<ExternalLink className="h-4 w-4 mr-2" />
							Open {pendingPlatform?.name}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
