import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeToolAllowed } from "../src/llm/claudePermissions.js";
import { createClaudeRunner } from "../src/llm/claude.js";
import { promptsDir } from "../src/realPorts.js";
import { fakePorts } from "./helpers/fakePorts.js";

const sdk = vi.hoisted(() => ({ query: vi.fn<(request: { prompt: string; options: Options }) => unknown>(), close: vi.fn() }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: sdk.query }));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

function response(structured_output: unknown, error?: string) {
  sdk.query.mockImplementation(() => Object.assign((async function* () {
    yield error ? { type: "result", subtype: "error_during_execution", errors: [error] } : { type: "result", subtype: "success", is_error: false, structured_output };
  })(), { close: sdk.close }));
}

describe("Claude provider", () => {
  it("requires backend API credentials instead of silently using a subscription login", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(() => createClaudeRunner(promptsDir)).toThrow("ANTHROPIC_API_KEY");
  });

  it("validates structured responses and closes its SDK query", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-only");
    const assessment = { verdict: "ready", hasAcceptanceCriteria: true, scope: "small", blockingQuestions: [], warnings: [], summary: "Ready." };
    response(assessment);
    const runner = createClaudeRunner(promptsDir, { model: "test-model" });
    const { ports } = fakePorts();
    expect(await runner.assessTicket({ ticket: "test", guidance: "" }, ports.repos)).toEqual(assessment);
    const options = sdk.query.mock.calls[0]?.[0].options;
    expect(options?.model).toBe("test-model");
    expect(options?.strictMcpConfig).toBe(true);
    expect(options?.settingSources).toEqual([]);
    expect(options?.outputFormat?.type).toBe("json_schema");
    expect(sdk.close).toHaveBeenCalled();
    response({ verdict: "guessed" });
    await expect(runner.assessTicket({ ticket: "test", guidance: "" }, ports.repos)).rejects.toThrow();
  });

  it("surfaces SDK execution failures", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-only");
    response(undefined, "billing failed");
    await expect(createClaudeRunner(promptsDir).runCoder({ role: "coder", prompt: "test", workingDirectory: os.tmpdir() })).rejects.toThrow("billing failed");
  });
});

describe("Claude tool policies", () => {
  it("keeps reviewers read-only and limits MCP access by role and operation", async () => {
    expect(await claudeToolAllowed("read", "Read", {}, os.tmpdir())).toBe(true);
    expect(await claudeToolAllowed("read", "StructuredOutput", {}, os.tmpdir())).toBe(true);
    expect(await claudeToolAllowed("read", "Bash", {}, os.tmpdir())).toBe(false);
    expect(await claudeToolAllowed("coder", "WebFetch", {}, os.tmpdir())).toBe(false);
    expect(await claudeToolAllowed("context", "mcp__atlassian__getJiraIssue", {}, os.tmpdir())).toBe(true);
    expect(await claudeToolAllowed("context", "mcp__atlassian__getAndUpdateIssue", {}, os.tmpdir())).toBe(false);
    expect(await claudeToolAllowed("browser", "mcp__playwright__browser_click", {}, os.tmpdir())).toBe(true);
    expect(await claudeToolAllowed("browser", "Bash", {}, os.tmpdir())).toBe(false);
  });

  it("rejects file edits outside the worktree, including a symlink escape", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "workflow-claude-"));
    try {
      const worktree = path.join(root, "worktree");
      const outside = path.join(root, "outside");
      await mkdir(worktree);
      await mkdir(outside);
      await symlink(outside, path.join(worktree, "linked"), "junction");
      expect(await claudeToolAllowed("coder", "Write", { file_path: "src\\new.ts" }, worktree)).toBe(true);
      expect(await claudeToolAllowed("coder", "Edit", { file_path: path.join(outside, "file.ts") }, worktree)).toBe(false);
      expect(await claudeToolAllowed("coder", "Write", { file_path: path.join(worktree, "linked", "file.ts") }, worktree)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
