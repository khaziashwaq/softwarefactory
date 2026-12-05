import { approveAll } from "@microsoft/copilot-sdk";
import type { PermissionHandler } from "@microsoft/copilot-sdk";

// The spec and review stages only investigate; any write, shell, MCP or network request is refused.
export const readOnly: PermissionHandler = (request) =>
  request.kind === "read" ? { kind: "approve-once" } : { kind: "reject" };

// The coder edits and runs commands inside the working copy but never reaches the network.
export const workspaceOnly: PermissionHandler = (request, invocation) =>
  request.kind === "url" ? { kind: "reject" } : approveAll(request, invocation);

// Atlassian is read-only for this tool: tools that read are allowed, anything that could change
// Jira or Confluence is refused even if the server mislabels it. Denials win over allowances.
const ATLASSIAN_WRITE = /(create|edit|update|delete|remove|add|transition|assign|write|comment|move|link|publish|archive|restore)/i;
const ATLASSIAN_READ = /^(get|search|fetch|find|list|lookup|read|query|resolve)/i;

export const atlassianReadOnly =
  (serverName: string, onDenied: (toolName: string) => void = () => undefined): PermissionHandler =>
  (request) => {
    if (request.kind === "read") return { kind: "approve-once" };
    if (request.kind === "mcp" && request.serverName === serverName) {
      const allowed = !ATLASSIAN_WRITE.test(request.toolName) && (request.readOnly || ATLASSIAN_READ.test(request.toolName));
      if (allowed) return { kind: "approve-once" };
      onDenied(request.toolName);
    }
    return { kind: "reject" };
  };

// The browser stage may read files and drive the named MCP server, and nothing else: it cannot
// edit code, run shell commands or fetch URLs directly.
export const browserOnly =
  (serverName: string): PermissionHandler =>
  (request) => {
    if (request.kind === "read") return { kind: "approve-once" };
    return request.kind === "mcp" && request.serverName === serverName ? { kind: "approve-once" } : { kind: "reject" };
  };
