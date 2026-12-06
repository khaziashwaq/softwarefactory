import { query } from "@anthropic-ai/claude-agent-sdk";
import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { WorkflowRunner, RunnerOptions } from "./runner.js";
import { CLAUDE_READ_TOOLS, claudeToolAllowed } from "./claudePermissions.js";
import type { ClaudeRole } from "./claudePermissions.js";
import { DEFAULT_ATLASSIAN_URL } from "./atlassian.js";
import { assessmentSchema, contextSchema, e2eSchema, findingsSchema, specSchema } from "./schemas.js";

export function createClaudeRunner(promptsDir: string, options: RunnerOptions = {}): WorkflowRunner {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("Claude requires ANTHROPIC_API_KEY in the backend environment. Credentials are never entered in the dashboard.");
  const active = new Set<Query>();

  async function execute(promptName: string, prompt: string, cwd: string, role: ClaudeRole, extra: Options = {}, schema?: z.ZodType): Promise<unknown> {
    const system = await readFile(path.join(promptsDir, `${promptName}.md`), "utf8");
    const session = query({
      prompt,
      options: {
        ...extra,
        cwd,
        model: options.model,
        settingSources: [],
        strictMcpConfig: true,
        tools: role === "coder" ? [...CLAUDE_READ_TOOLS, "Edit", "Write", "Bash"] : CLAUDE_READ_TOOLS,
        permissionMode: "default",
        systemPrompt: { type: "preset", preset: "claude_code", append: `${system}\nDo not access the network from shell commands, push branches, or publish changes. Publishing is handled separately after human approval.` },
        abortController: new AbortController(),
        outputFormat: schema ? { type: "json_schema", schema: z.toJSONSchema(schema) } : undefined,
        canUseTool: async (tool, input) => await claudeToolAllowed(role, tool, input, cwd)
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: `The ${role} stage does not permit ${tool} here.` },
        hooks: {
          PreToolUse: [{
            hooks: [async (input) => {
              if (input.hook_event_name !== "PreToolUse") return {};
              const parsed = z.record(z.string(), z.unknown()).safeParse(input.tool_input);
              const allowed = parsed.success && await claudeToolAllowed(role, input.tool_name, parsed.data, cwd);
              return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: allowed ? "allow" : "deny", permissionDecisionReason: `Workflow ${role} tool policy` } };
            }],
          }],
        },
      },
    });
    active.add(session);
    const timer = setTimeout(() => session.close(), 30 * 60 * 1000);
    try {
      for await (const message of session) {
        if (role === "context" && message.type === "system" && message.subtype === "init") {
          const servers = await session.mcpServerStatus();
          if (!servers.some((server) => server.name === "atlassian" && server.status === "connected")) {
            throw new Error("Claude could not connect to Atlassian MCP. Configure ATLASSIAN_MCP_TOKEN for an authenticated MCP endpoint, or use Copilot for browser OAuth.");
          }
        }
        if (message.type !== "result") continue;
        if (message.subtype !== "success") throw new Error(`Claude ${promptName} failed: ${message.errors.join("; ")}`);
        if (message.is_error) throw new Error(`Claude ${promptName} failed: ${message.result}`);
        return schema ? schema.parse(message.structured_output) : message.result;
      }
      throw new Error(`Claude ${promptName} ended without a result (possibly timed out).`);
    } finally {
      clearTimeout(timer);
      session.close();
      active.delete(session);
    }
  }

  return {
    async gatherContext(request) {
      const token = process.env.ATLASSIAN_MCP_TOKEN;
      return contextSchema.parse(await execute("context", [
        `Ticket:\n${request.ticket}`,
        `Jira key: ${request.jiraKey ?? "(none)"}`,
        `Read every linked page; do not guess its content:\n${request.links.map((link) => `${link.kind}: ${link.url}`).join("\n")}`,
      ].join("\n\n"), request.workingDirectory, "context", {
        mcpServers: { atlassian: { type: "http", url: options.atlassianUrl ?? DEFAULT_ATLASSIAN_URL, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) } },
      }, contextSchema));
    },
    async assessTicket(request, repos) {
      return assessmentSchema.parse(await execute("readiness", `Repositories:\n${repos.map((repo) => `${repo.name}: ${repo.repoPath} ${repo.description ?? ""}`).join("\n")}\n\nGuidance:\n${request.guidance}\n\nTicket:\n${request.ticket}`, repos[0].repoPath, "read", { additionalDirectories: repos.slice(1).map((repo) => repo.repoPath) }, assessmentSchema));
    },
    async proposeSpec(ticket, guidance, repos) {
      return specSchema.parse(await execute("spec", `Repositories (use these exact names in repoPlans):\n${repos.map((repo) => `${repo.name}: ${repo.repoPath} ${repo.description ?? ""}`).join("\n")}\n\nGuidance:\n${guidance}\n\nTicket:\n${ticket}`, repos[0].repoPath, "read", { additionalDirectories: repos.slice(1).map((repo) => repo.repoPath) }, specSchema));
    },
    async runCoder(request) {
      await execute(request.role, request.prompt, request.workingDirectory, "coder");
    },
    async review(request) {
      const result = findingsSchema.parse(await execute(`review-${request.role}`, `Guidance:\n${request.guidance}\n\nSpec:\n${JSON.stringify(request.spec)}\n\nChanges:\n${request.repos.map((repo) => `Repository ${repo.repo}:\n${repo.diff}`).join("\n\n")}\nSet each finding's repo to the repository it belongs to.`, request.repos[0].repoPath, "read", { additionalDirectories: request.repos.slice(1).map((repo) => repo.repoPath) }, findingsSchema));
      return result.findings.map((finding) => ({ ...finding, reviewer: request.role, round: request.round }));
    },
    async runE2e(request, artifactsDir) {
      const args = ["-y", process.env.AGENT_PLAYWRIGHT_MCP ?? "@playwright/mcp@0.0.86", "--browser", process.env.AGENT_E2E_BROWSER ?? "chrome", "--headless", "--output-dir", artifactsDir];
      const playwright = process.platform === "win32" ? { command: "cmd", args: ["/c", "npx", ...args] } : { command: "npx", args };
      const result = e2eSchema.parse(await execute("e2e", `Spec:\n${JSON.stringify(request.spec)}\n\nRunning services:\n${JSON.stringify(request.services)}\n\nNavigation notes:\n${request.notes}\n\nRepository names: ${Object.keys(request.repoPaths).join(", ")}. Save screenshots under ${artifactsDir}; list absolute paths.`, Object.values(request.repoPaths)[0], "browser", { mcpServers: { playwright } }, e2eSchema));
      return { ran: true, ...result };
    },
    async close() {
      for (const session of active) session.close();
      active.clear();
    },
  };
}
