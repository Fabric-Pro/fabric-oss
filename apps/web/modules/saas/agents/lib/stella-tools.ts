import {
	getFromLocalStorage,
	STORAGE_KEYS,
	setToLocalStorage,
} from "../hooks/useAgentConfigPersistence";
// Fabric AI tools available for semantic routing
export const STELLA_SEARCH = "search_fabric_context";
export const FABRIC_AI_TOOLS = [
	{
		id: "fabric_pattern",
		name: "Apply Pattern",
		description:
			"Apply Fabric AI patterns to text content for analysis, summarization, or transformation",
		category: "Patterns",
	},
	{
		id: "fabric_analyze_youtube",
		name: "Analyze YouTube Video",
		description:
			"Extract transcript and apply a pattern to summarize or analyze YouTube videos",
		category: "YouTube",
	},
	{
		id: "fabric_youtube_transcript",
		name: "YouTube Transcript",
		description:
			"Extract plain transcript from YouTube videos without pattern analysis",
		category: "YouTube",
	},
	{
		id: "fabric_youtube_metadata",
		name: "YouTube Metadata",
		description:
			"Get video title, channel, views, duration, and other metadata",
		category: "YouTube",
	},
	{
		id: "fabric_youtube_comments",
		name: "YouTube Comments",
		description: "Retrieve comments and discussions from YouTube videos",
		category: "YouTube",
	},
	{
		id: "fabric_youtube_playlist",
		name: "YouTube Playlist",
		description: "Get all video IDs and details from a YouTube playlist",
		category: "YouTube",
	},
	{
		id: "fabric_scrape_url",
		name: "Scrape URL",
		description: "Extract readable content from web pages using Jina AI",
		category: "Web",
	},
	{
		id: "fabric_readability",
		name: "HTML Readability",
		description: "Extract main readable content from raw HTML",
		category: "Web",
	},
	{
		id: "fabric_transcribe_audio",
		name: "Transcribe Audio",
		description: "Convert audio files to text using whisper transcription",
		category: "Audio",
	},
	{
		id: "fabric_list_patterns",
		name: "List Patterns",
		description: "List all available Fabric patterns for content analysis",
		category: "Discovery",
	},
	{
		id: "fabric_list_models",
		name: "List Models",
		description: "List available AI models configured in Fabric",
		category: "Discovery",
	},
	{
		id: "fabric_get_context",
		name: "Get Context",
		description: "Retrieve a context definition from Fabric",
		category: "Contexts",
	},
	{
		id: "fabric_list_contexts",
		name: "List Contexts",
		description: "List all available Fabric contexts",
		category: "Contexts",
	},
	{
		id: "fabric_get_strategy",
		name: "Get Strategy",
		description: "Retrieve a strategy definition from Fabric",
		category: "Strategies",
	},
	{
		id: "fabric_list_strategies",
		name: "List Strategies",
		description: "List all available Fabric strategies",
		category: "Strategies",
	},
	{
		id: "fabric_template_plugins",
		name: "Template Plugins",
		description:
			"List available template plugins for pattern customization",
		category: "Discovery",
	},
	// Web search and analysis tools
	{
		id: "fabric_web_search",
		name: "Web Search",
		description: "Search the web using Jina AI and return relevant results",
		category: "Web",
	},
	{
		id: "fabric_search_and_analyze",
		name: "Search & Analyze",
		description:
			"Search the web and analyze combined results using a Fabric pattern",
		category: "Web",
	},
	{
		id: "fabric_scrape_and_analyze",
		name: "Scrape & Analyze",
		description:
			"Scrape content from a web page and analyze it using a Fabric pattern",
		category: "Web",
	},
	// Library RAG tools
	{
		id: STELLA_SEARCH,
		name: "Search Fabric",
		description:
			"Let Stella search accessible project sources, work items and workspace files when nothing is attached.",
		category: "Library",
	},
	{
		id: "workspace_rag_query",
		name: "Library Query",
		description:
			"Search and retrieve information from your library documents",
		category: "Library",
	},
	{
		id: "workspace_rag_summarize",
		name: "Library Summarize",
		description:
			"Summarize or get an overview of documents in your library",
		category: "Library",
	},
	// Image generation tools
	{
		id: "fabric_generate_image",
		name: "Image Generation",
		description: "Generate and edit images using AI with text prompts",
		category: "Image",
	},
	// First-class Frame tools
	{
		id: "fabric_create_frame",
		name: "Create Frame",
		description:
			"Generate an interactive frame with HTML, Mermaid, or Markdown content",
		category: "Frames",
	},
	{
		id: "fabric_create_slideshow",
		name: "Create Slideshow",
		description:
			"Generate a multi-slide interactive slideshow presentation",
		category: "Frames",
	},
	{
		id: "fabric_update_frame",
		name: "Update Frame",
		description: "Update the content or metadata of an existing frame",
		category: "Frames",
	},
	{
		id: "fabric_edit_frame_block",
		name: "Edit Frame Block",
		description: "Apply text edits to one saved frame block",
		category: "Frames",
	},
	{
		id: "fabric_get_frame",
		name: "Get Frame",
		description: "Retrieve a frame by ID to view its content",
		category: "Frames",
	},
	{
		id: "fabric_list_frames",
		name: "List Frames",
		description: "List all frames created in the current context",
		category: "Frames",
	},
	{
		id: "fabric_share_frame",
		name: "Share Frame",
		description: "Publish a frame with a public share link",
		category: "Frames",
	},
];

// Both Stella entry points honor the same defaults, saved exclusions and migration.
export function readEnabledFabricTools(): string[] {
	const FRAMES_OFF_MIGRATION_FLAG = "fabric-orchestrator-frames-off-migrated";
	const migrated =
		getFromLocalStorage<number>(FRAMES_OFF_MIGRATION_FLAG, 0) === 1;
	const markMigrated = () => setToLocalStorage(FRAMES_OFF_MIGRATION_FLAG, 1);
	const frameToolIds = new Set(
		FABRIC_AI_TOOLS.filter((t) => t.category === "Frames").map((t) => t.id),
	);
	const defaultIds = FABRIC_AI_TOOLS.filter(
		(t) => t.category !== "YouTube" && t.category !== "Frames",
	).map((t) => t.id);

	const saved = getFromLocalStorage<string[] | null>(
		STORAGE_KEYS.FABRIC_TOOLS,
		null,
	);
	if (!Array.isArray(saved)) {
		// Fresh user — already starts with the new default. Set the
		// migration flag so a subsequent opt-in to a Frame tool isn't
		// pruned away on the next load.
		if (!migrated) {
			markMigrated();
		}
		return defaultIds;
	}

	// One-time migration: existing users had Frames in their saved set
	// because the prior default included them. Prune Frames and persist
	// so the next refresh doesn't re-hydrate them. The migration flag
	// prevents re-pruning if the user later opts in.
	let working = saved.filter((id): id is string => typeof id === "string");
	if (!migrated) {
		working = working.filter((id) => !frameToolIds.has(id));
		setToLocalStorage(STORAGE_KEYS.FABRIC_TOOLS, working);
		markMigrated();
	}

	// A saved selection, including "None", is an explicit allow-list.
	// Never grant new tools or turn disabled tools back on at reload.
	return working;
}
