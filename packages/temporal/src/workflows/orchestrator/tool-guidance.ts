// Keep the exact stock text shared between workflow assembly and the
// activity. Existing workflows must continue emitting the same prompt bytes.
export function searchToolsDescription(neutralExamples: boolean) {
	return `Search for available MCP tools, capabilities, and AI agents that can help with your task.
Use this BEFORE attempting to call any tool you're not familiar with.
Returns matching tools with their inputSchema — always call tools exactly as their schema specifies.

Tips for effective queries:
${
	neutralExamples
		? `- Include the service/server name when you know it (e.g., "GitHub create issue", "Jira create ticket", "Slack send message")
- Describe the action you want to perform (e.g., "create a card", "send a message", "query data")
- Be specific — "Jira create bug ticket" finds better results than "create ticket"`
		: `- Include the service/server name when you know it (e.g., "Excalidraw create diagram", "GitHub create issue", "Jira create ticket")
- Describe the action you want to perform (e.g., "create a card", "send a message", "query data")
- Be specific — "create Excalidraw architecture diagram" finds better results than "create diagram"`
}

IMPORTANT: Always call this when you need to interact with external systems,
databases, project management tools, or any capability you're uncertain about.`;
}

export function toolUsageGuidance(promptAuditApplied: boolean) {
	return `\n\nTool usage: call every tool exactly as its inputSchema specifies. If a parameter is typed as "string" but its description says it expects JSON or an array, JSON.stringify() the value before passing it. Never call a tool with empty args {}${promptAuditApplied ? " when its inputSchema lists required parameters" : ""}.

CRITICAL: NEVER fill tool parameters with placeholder or example values (e.g. "your-repo-owner", "example-org", "my-repo", "YOUR_VALUE", "<owner>"). When required information like a repository owner, repo name, channel ID, or similar identifier is not explicitly stated by the user:
1. FIRST try to discover it using available tools (e.g. use "search_commits" with the commit SHA to find owner/repo, use "get_authenticated_user" to find the current user's GitHub login, use "list_repositories" to list available repos).
2. Only ask the user if the information cannot be discovered through tool calls.
Never guess or use example values — always use real data from API responses.`;
}
