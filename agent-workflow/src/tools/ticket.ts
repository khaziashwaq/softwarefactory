import { readFile } from "node:fs/promises";
import { runCommand } from "./shell.js";

export type TicketSource =
  | { kind: "text"; text: string }
  | { kind: "file"; path: string }
  | { kind: "jira"; key: string }
  | { kind: "github"; number: string };

export interface TicketDeps {
  env: NodeJS.ProcessEnv;
  fetchJson: (url: string, headers: Record<string, string>) => Promise<unknown>;
  runGh: (args: string, cwd: string) => Promise<string>;
  readText: (file: string) => Promise<string>;
}

interface AdfNode {
  type?: string;
  text?: string;
  content?: AdfNode[];
  attrs?: { url?: string };
  marks?: Array<{ type: string; attrs?: { href?: string } }>;
}

const BLOCK_TYPES = new Set(["paragraph", "heading", "codeBlock", "blockquote", "listItem", "tableRow"]);
const CARD_TYPES = new Set(["inlineCard", "blockCard", "embedCard"]);

// Jira Cloud returns rich text as Atlassian Document Format; flatten it to plain text for the model.
// Link targets are kept, because specs are often linked rather than pasted.
export function adfToText(node: AdfNode | string | null | undefined): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") {
    const text = node.text ?? "";
    const href = node.marks?.find((mark) => mark.type === "link")?.attrs?.href;
    return href && href !== text ? `${text} (${href})` : text;
  }
  if (CARD_TYPES.has(node.type ?? "")) return node.attrs?.url ?? "";
  if (node.type === "hardBreak") return "\n";
  const inner = (node.content ?? []).map((child) => adfToText(child)).join(node.type === "tableRow" ? " | " : "");
  if (node.type === "listItem") return `- ${inner.trim()}\n`;
  return BLOCK_TYPES.has(node.type ?? "") ? `${inner}\n` : inner;
}

interface JiraIssue {
  key: string;
  fields: {
    summary?: string;
    issuetype?: { name?: string };
    labels?: string[];
    description?: AdfNode | string | null;
    comment?: { comments?: Array<{ author?: { displayName?: string }; body?: AdfNode | string }> };
  };
}

export function formatJiraIssue(issue: JiraIssue): string {
  const { fields } = issue;
  const comments = (fields.comment?.comments ?? []).slice(-10).map((comment) => `${comment.author?.displayName ?? "someone"}: ${adfToText(comment.body).trim()}`);
  return [
    `${issue.key}: ${fields.summary ?? ""}`,
    `Type: ${fields.issuetype?.name ?? "unknown"}${fields.labels?.length ? `\nLabels: ${fields.labels.join(", ")}` : ""}`,
    `Description:\n${adfToText(fields.description).trim() || "(none)"}`,
    comments.length ? `Recent comments:\n${comments.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

interface GithubIssue {
  number: number;
  title: string;
  body?: string;
  labels?: Array<{ name: string }>;
  comments?: Array<{ author?: { login?: string }; body: string }>;
}

export function formatGithubIssue(issue: GithubIssue): string {
  const comments = (issue.comments ?? []).slice(-10).map((comment) => `${comment.author?.login ?? "someone"}: ${comment.body.trim()}`);
  return [
    `#${issue.number}: ${issue.title}`,
    issue.labels?.length ? `Labels: ${issue.labels.map((label) => label.name).join(", ")}` : "",
    `Description:\n${issue.body?.trim() || "(none)"}`,
    comments.length ? `Recent comments:\n${comments.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const realTicketDeps = (): TicketDeps => ({
  env: process.env,
  fetchJson: async (url, headers) => {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`${url} returned ${response.status}: ${(await response.text()).slice(0, 300)}`);
    return response.json();
  },
  runGh: async (args, cwd) => {
    const { code, output } = await runCommand(`gh ${args}`, cwd);
    if (code !== 0) throw new Error(`gh ${args} failed:\n${output}`);
    return output;
  },
  readText: (file) => readFile(file, "utf8"),
});

export interface ResolvedTicket {
  text: string;
  // Set when only the key is known, so the Atlassian stage must read the issue itself.
  jiraKey?: string;
}

export async function resolveTicket(source: TicketSource, repoPath: string, deps: TicketDeps = realTicketDeps()): Promise<ResolvedTicket> {
  switch (source.kind) {
    case "text":
      return { text: source.text };
    case "file":
      return { text: await deps.readText(source.path) };
    case "github": {
      const output = await deps.runGh(`issue view ${source.number} --json number,title,body,labels,comments`, repoPath);
      return { text: formatGithubIssue(JSON.parse(output) as GithubIssue) };
    }
    case "jira": {
      const { JIRA_BASE_URL: base, JIRA_EMAIL: email, JIRA_API_TOKEN: token } = deps.env;
      // Without an API token the issue is read through the Atlassian MCP server after browser sign-in.
      if (!base || !email || !token) return { text: `Jira issue ${source.key}`, jiraKey: source.key };
      const url = `${base.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(source.key)}?fields=summary,description,issuetype,labels,comment`;
      const auth = Buffer.from(`${email}:${token}`).toString("base64");
      return { text: formatJiraIssue((await deps.fetchJson(url, { Authorization: `Basic ${auth}`, Accept: "application/json" })) as JiraIssue) };
    }
  }
}
