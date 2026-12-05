import { findMissing } from "../gates/coverage.js";
import type { ContextDocument, WorkflowStateType } from "../state.js";
import type { ContextResult, Ports } from "../ports.js";
import { extractAtlassianLinks } from "../tools/atlassianLinks.js";
import type { StateUpdate } from "./timed.js";

const MAX_DOC_CHARS = 40_000;
const MAX_TOTAL_CHARS = 120_000;

// Linked documents are capped so one huge page cannot crowd out the ticket and the repo guidance.
export function capDocuments(documents: ContextDocument[]): { documents: ContextDocument[]; truncated: string[] } {
  const truncated: string[] = [];
  let remaining = MAX_TOTAL_CHARS;
  const capped = documents.map((doc) => {
    const limit = Math.max(0, Math.min(MAX_DOC_CHARS, remaining));
    remaining -= Math.min(doc.content.length, limit);
    if (doc.content.length <= limit) return doc;
    truncated.push(doc.title);
    return { ...doc, content: `${doc.content.slice(0, limit)}\n[truncated: document is longer than the ${limit} characters kept]` };
  });
  return { documents: capped, truncated };
}

export function renderContext(documents: ContextDocument[]): string {
  return documents.map((doc) => `## Linked ${doc.kind} document: ${doc.title}\nSource: ${doc.url}\n\n${doc.content.trim()}`).join("\n\n");
}

// The ticket plus every linked document fetched for it; what the readiness check and the planner read.
export const withContext = (state: Pick<WorkflowStateType, "ticket" | "context">): string =>
  state.context.length > 0 ? `${state.ticket}\n\n${renderContext(state.context)}` : state.ticket;

const fail = (problems: string[]): StateUpdate => ({
  status: "needs_human",
  log: [`gather_context: ${problems.join("; ")}. Stopping rather than planning without it; fix access or paste the content into the ticket.`],
});

// Reads what the ticket links to before any planning happens. A linked Confluence page that cannot
// be read stops the run: a spec written without its spec would look fine and be wrong.
export const createContextNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  const links = extractAtlassianLinks(state.ticket);
  const confluence = links.filter((link) => link.kind === "confluence");
  if (links.length === 0 && !state.jiraKey) return { log: ["gather_context: nothing to read beyond the ticket"] };
  if (!state.options.atlassian) {
    return confluence.length > 0 || state.jiraKey
      ? fail(["Atlassian access is disabled (--no-atlassian) but the ticket needs it"])
      : { log: [`gather_context: ${links.length} Jira link(s) not read (Atlassian access disabled)`] };
  }

  let result: ContextResult;
  try {
    result = await ports.gatherContext({ ticket: state.ticket, links, jiraKey: state.jiraKey, workingDirectory: ports.repos[0].repoPath });
  } catch (error) {
    return fail([`could not read Atlassian content: ${error instanceof Error ? error.message : String(error)}`]);
  }
  const missing = findMissing(links, state.jiraKey, result);
  if (missing.length > 0) return fail(missing.map((entry) => `${entry.url} (${entry.reason})`));

  const { documents, truncated } = capDocuments(result.documents);
  const notes = [
    `gather_context: read ${documents.length} document(s): ${documents.map((doc) => doc.title).join(", ")}`,
    ...truncated.map((title) => `gather_context: truncated "${title}"`),
    ...result.unreadable.map((entry) => `gather_context: could not read optional link ${entry.url} (${entry.reason})`),
  ];
  return { context: documents, log: notes };
};

export const routeAfterContext = (state: Pick<WorkflowStateType, "status">) => (state.status === "needs_human" ? "end" : "write_spec");
