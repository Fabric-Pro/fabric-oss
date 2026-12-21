/**
 * @fabricorg/cli — fabric command
 *
 * Usage: fabric <command> [subcommand] [options]
 *
 * Exit codes:
 *   0  success
 *   1  general failure
 *   2  invalid usage / bad arguments
 *   3  auth failure
 *   4  not found
 *   5  forbidden
 *   6  rate limited
 *   7  validation error
 */

import path from "node:path";
import { Command } from "commander";
import packageJson from "../../package.json";
import { buildAgentsCommand } from "../commands/agents/index.js";
import { buildKeysCommand } from "../commands/auth/keys.js";
import { buildLoginCommand } from "../commands/auth/login.js";
import { buildLogoutCommand } from "../commands/auth/logout.js";
import { buildWhoamiCommand } from "../commands/auth/whoami.js";
import { buildChatsCommand } from "../commands/chats/index.js";
import { buildCompletionCommand } from "../commands/completion/index.js";
import { buildConnectCommand } from "../commands/connect/chatgpt.js";
import { buildContextCommand } from "../commands/context/index.js";
import { buildCtxCommand } from "../commands/ctx/index.js";
import { buildFeaturesCommand } from "../commands/features/index.js";
import { buildFramesCommand } from "../commands/frames/index.js";
import { buildInstructionsCommand } from "../commands/instructions/index.js";
import { buildMcpCommand } from "../commands/mcp/index.js";
import { buildMemoryCommand } from "../commands/memory/index.js";
import { buildOrgsCommand } from "../commands/orgs/index.js";
import { buildProjectsCommand } from "../commands/projects/index.js";
import { buildPromptsCommand } from "../commands/prompts/index.js";
import { buildPrototypesCommand } from "../commands/prototypes/index.js";
import { buildPublishingCommand } from "../commands/publishing.js";
import { buildReportsCommand } from "../commands/reports/index.js";
import { buildReposCommand } from "../commands/repos/index.js";
import { buildSkillsCommand } from "../commands/skills/index.js";
import { buildTimeCommand } from "../commands/time/index.js";
import { buildWorkflowsCommand } from "../commands/workflows/index.js";
import { buildWorkspacesCommand } from "../commands/workspaces/index.js";
import { getConfigPath } from "../lib/config.js";
import { hookTiming } from "../lib/instructions/hook-timing.js";
import { setPluginNamesDirectory } from "../lib/plugin/plugin-names.js";

// The session hook's deadline counts from when this process began, and the
// hook ends the process itself once its output is written (hook-timing.ts).
hookTiming.processStartedAt = Math.round(Date.now() - process.uptime() * 1000);
hookTiming.exitWhenDone = true;

// Readable plugin names live beside the CLI's config (plugin-names.ts).
setPluginNamesDirectory(() => path.dirname(getConfigPath()));

const program = new Command();

program
	.name("fabric")
	.description("Fabric AI platform CLI — portal, MCP, and agent delegation")
	.version(packageJson.version)
	.option(
		"--format <format>",
		"Output format: table|json|yaml|csv|plain|quiet",
		process.env.FABRIC_FORMAT ?? "table",
	)
	.option("--json", "Shorthand for --format json")
	.option(
		"--plain",
		"Shorthand for --format plain (tab-separated, pipe-friendly)",
	)
	.option("--no-color", "Disable ANSI color output (also honors NO_COLOR)")
	.addHelpText(
		"after",
		`
Examples:
  $ fabric auth login
  $ fabric connect
  $ fabric agents delegate --target remote --harness claude-max --prompt "Implement OAuth callback"
  $ fabric agents desktop --project proj_123 --view allSessions
  $ fabric mcp tools --stateless
  $ fabric mcp call fabric_get_identity --stateless --durable

Environment Variables:
  FABRIC_API_KEY     API key (fab_... or org_...) for non-interactive authentication
  FABRIC_BASE_URL    Fabric instance URL (default: https://app.fabric.pro)
  FABRIC_FORMAT      Default output format (table|json|yaml|csv|plain|quiet)
  NO_COLOR           Set to any non-empty value to disable ANSI color output
`,
	)
	.hook("preAction", (thisCommand) => {
		const opts = thisCommand.optsWithGlobals();
		if (typeof opts.format === "string") {
			process.env.FABRIC_FORMAT = opts.format;
		}
		if (opts.color === false) {
			process.env.FABRIC_NO_COLOR = "1";
		}
		if (opts.json) {
			process.env.FABRIC_FORMAT = "json";
		} else if (opts.plain) {
			process.env.FABRIC_FORMAT = "plain";
		}
	});

// ---------------------------------------------------------------------------
// fabric auth
// ---------------------------------------------------------------------------
const auth = new Command("auth").description(
	"Authenticate and manage API keys",
);
auth.addCommand(buildLoginCommand());
auth.addCommand(buildLogoutCommand());
auth.addCommand(buildWhoamiCommand());
auth.addCommand(buildKeysCommand());
program.addCommand(auth);

// ---------------------------------------------------------------------------
// fabric connect — personal AI subscriptions
// ---------------------------------------------------------------------------
program.addCommand(buildConnectCommand());

// ---------------------------------------------------------------------------
// fabric ctx
// ---------------------------------------------------------------------------
program.addCommand(buildCtxCommand());

// ---------------------------------------------------------------------------
// fabric orgs
// ---------------------------------------------------------------------------
program.addCommand(buildOrgsCommand());

// ---------------------------------------------------------------------------
// fabric projects
// ---------------------------------------------------------------------------
program.addCommand(buildProjectsCommand());
program.addCommand(buildPublishingCommand());

// ---------------------------------------------------------------------------
// fabric repos
// ---------------------------------------------------------------------------
program.addCommand(buildReposCommand());

// ---------------------------------------------------------------------------
// fabric features
// ---------------------------------------------------------------------------
program.addCommand(buildFeaturesCommand());

// ---------------------------------------------------------------------------
// fabric workflows
// ---------------------------------------------------------------------------
program.addCommand(buildWorkflowsCommand());

// ---------------------------------------------------------------------------
// fabric prompts
// ---------------------------------------------------------------------------
program.addCommand(buildPromptsCommand());

// ---------------------------------------------------------------------------
// fabric agents
// ---------------------------------------------------------------------------
program.addCommand(buildAgentsCommand());

// ---------------------------------------------------------------------------
// fabric skills
// ---------------------------------------------------------------------------
program.addCommand(buildSkillsCommand());

// ---------------------------------------------------------------------------
// fabric instructions
// ---------------------------------------------------------------------------
program.addCommand(buildInstructionsCommand());

// ---------------------------------------------------------------------------
// fabric context — project Context (knowledge sources), not `fabric ctx`
// ---------------------------------------------------------------------------
program.addCommand(buildContextCommand());

// ---------------------------------------------------------------------------
// fabric memory — Living Memory's write folders as plain files
// ---------------------------------------------------------------------------
program.addCommand(buildMemoryCommand());

// ---------------------------------------------------------------------------
// fabric mcp
// ---------------------------------------------------------------------------
program.addCommand(buildMcpCommand());

// ---------------------------------------------------------------------------
// fabric frames
// ---------------------------------------------------------------------------
program.addCommand(buildFramesCommand());

// ---------------------------------------------------------------------------
// fabric prototypes
// ---------------------------------------------------------------------------
program.addCommand(buildPrototypesCommand());

// ---------------------------------------------------------------------------
// fabric workspaces
// ---------------------------------------------------------------------------
program.addCommand(buildWorkspacesCommand());

// ---------------------------------------------------------------------------
// fabric chats
// ---------------------------------------------------------------------------
program.addCommand(buildChatsCommand());

// ---------------------------------------------------------------------------
// fabric reports
// ---------------------------------------------------------------------------
program.addCommand(buildReportsCommand());
program.addCommand(buildTimeCommand());

// ---------------------------------------------------------------------------
// fabric completion
// ---------------------------------------------------------------------------
program.addCommand(buildCompletionCommand());

// ---------------------------------------------------------------------------
// fabric config
// ---------------------------------------------------------------------------
const config = new Command("config").description("Show CLI configuration");
config
	.command("path")
	.description("Print the path to the config file")
	.action(() => {
		process.stdout.write(`${getConfigPath()}\n`);
	});
program.addCommand(config);

// ---------------------------------------------------------------------------
// Global error handler — structured JSON for --format json
// ---------------------------------------------------------------------------
process.on("unhandledRejection", (reason) => {
	const message = reason instanceof Error ? reason.message : String(reason);
	if (process.env.FABRIC_FORMAT === "json") {
		process.stderr.write(
			JSON.stringify({ error: { message, code: "UNHANDLED_ERROR" } }) +
				"\n",
		);
	} else {
		process.stderr.write(`✗ ${message}\n`);
	}
	process.exit(1);
});

program.parse(process.argv);
