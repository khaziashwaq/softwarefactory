import { realpath } from "node:fs/promises";
import path from "node:path";

export type ClaudeRole = "read" | "coder" | "context" | "browser";
export const CLAUDE_READ_TOOLS = ["Read", "Glob", "Grep"];
const ATLASSIAN_WRITE = /(create|edit|update|delete|remove|add|transition|assign|write|comment|move|link|publish|archive|restore)/i;
const ATLASSIAN_READ = /^(get|search|fetch|find|list|lookup|read|query|resolve)/i;

async function resolvedDestination(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    const parent = path.dirname(file);
    if (parent === file) throw error;
    return path.join(await resolvedDestination(parent), path.basename(file));
  }
}

export async function claudeToolAllowed(role: ClaudeRole, tool: string, input: Record<string, unknown>, cwd: string): Promise<boolean> {
  if (tool === "StructuredOutput") return true;
  if (CLAUDE_READ_TOOLS.includes(tool)) return true;
  if (role === "context" && tool.startsWith("mcp__atlassian__")) {
    const name = tool.slice("mcp__atlassian__".length);
    return !ATLASSIAN_WRITE.test(name) && ATLASSIAN_READ.test(name);
  }
  if (role === "browser") return tool.startsWith("mcp__playwright__");
  if (role !== "coder") return false;
  if (tool === "Bash") return true;
  if (tool !== "Edit" && tool !== "Write") return false;
  if (typeof input.file_path !== "string" || !input.file_path) return false;
  const root = await realpath(cwd);
  const destination = await resolvedDestination(path.resolve(root, input.file_path));
  const relative = path.relative(root, destination);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
