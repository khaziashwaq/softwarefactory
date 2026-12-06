import { Command } from "@langchain/langgraph";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { stringify } from "yaml";
import type { TargetConfig } from "./config.js";
import { buildGraph, buildReadinessGraph } from "./graph.js";
import { writeLedger } from "./ledger.js";
import { createRunner } from "./llm/runner.js";
import type { PublishApprovalRequest } from "./nodes/delivery.js";
import type { AuthorizeRequest } from "./nodes/planning.js";
import { createRealPorts, profilesDir, promptsDir, runsDir, workRoot } from "./realPorts.js";
import { resolveTarget } from "./target.js";
import { resolveTicket } from "./tools/ticket.js";
import { openUrl } from "./tools/browser.js";
import type { TicketSource } from "./tools/ticket.js";
import type { PublishMode, WorkflowStateType } from "./state.js";

const USAGE = `Usage:
  agent-workflow detect --repo <path|git-url> [--repo <path|git-url> ...] [--profile <name>]
  agent-workflow check --repo <path|git-url> [--repo ...] <ticket>     readiness check only
  agent-workflow run --repo <path|git-url> [--repo <path|git-url> ...] <ticket> [options]

The delivery process: read the ticket, check it is ready (scope, acceptance criteria, repo access,
runnable tests), have an engineer authorize it, then implement, review and verify autonomously and
stop at a draft PR for a human to inspect and merge.

Repeat --repo for a ticket that spans several repositories (for example a frontend and its
backend). The planner splits the work per repo, implements providers before consumers, reviews all
diffs together, verifies with every service running, and opens one linked draft PR per repo.

Ticket (one of):
  --ticket <text>        --ticket-file <path>
  --jira <KEY>           read over REST if JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN are set,
                         otherwise through the Atlassian sign-in below
  --issue <number>       GitHub issue, read with gh from the first repo

Options:
  --authorize            pre-approve low and medium risk plans (high risk always asks a human)
  --skip-readiness       skip the readiness check
  --profile <name>       profile under profiles/ (single repo only; default: repo folder name)
  --max-rounds <n>       fix attempts shared by checks, reviews and E2E across all repos (default 3)
  --provider copilot|claude  agent provider (default: copilot)
  --model <id>           model for the selected provider
  --publish | --no-publish   push and open draft PRs without asking / never (default: ask)
  --skip-e2e             skip the Playwright stage
  --no-atlassian         do not read linked Confluence/Jira content (stops if the ticket needs it)
  --remember-atlassian   keep the Atlassian sign-in in the OS keychain (default: sign in each run)

Links to Confluence pages in the ticket are read through the Atlassian MCP server. A browser
window opens for you to sign in; the run stops if a linked page cannot be read.`;

const OPTIONS = {
  repo: { type: "string", multiple: true },
  profile: { type: "string" },
  ticket: { type: "string" },
  "ticket-file": { type: "string" },
  jira: { type: "string" },
  issue: { type: "string" },
  "max-rounds": { type: "string", default: "3" },
  model: { type: "string" },
  provider: { type: "string", default: "copilot" },
  publish: { type: "boolean" },
  "no-publish": { type: "boolean" },
  "skip-e2e": { type: "boolean" },
  "no-atlassian": { type: "boolean" },
  "remember-atlassian": { type: "boolean" },
  authorize: { type: "boolean" },
  "skip-readiness": { type: "boolean" },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>["values"];

function providerOf(values: Values) {
  if (values.provider !== "copilot" && values.provider !== "claude") throw new Error("--provider must be copilot or claude");
  return values.provider;
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    console.log(`${question} -> no (non-interactive; pass --publish to approve publishing)`);
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

const list = (items: string[], indent = "  ") => items.map((item) => `${indent}- ${item}`).join("\n");

function answer(request: AuthorizeRequest | PublishApprovalRequest): Promise<boolean> {
  if (request.kind === "authorize") {
    const { spec, readiness } = request;
    console.log(`\nAuthorize ${request.ticketKey || "this ticket"}? Risk: ${request.tier}${request.reasons.length ? ` (${request.reasons.join("; ")})` : ""}`);
    if (readiness) {
      console.log(`Readiness: ${readiness.verdict} | scope ${readiness.scope} | acceptance criteria ${readiness.hasAcceptanceCriteria ? "present" : "MISSING"}`);
      if (readiness.summary) console.log(`  ${readiness.summary}`);
      readiness.warnings.forEach((text) => console.log(`  warning: ${text}`));
    }
    console.log(`\nSummary: ${spec.summary}`);
    for (const plan of spec.repoPlans) console.log(`\n${plan.repo}: ${plan.summary}\n  Planned files:\n${list(plan.plannedFiles, "    ")}`);
    if (spec.contract) console.log(`\nContract:\n${spec.contract}`);
    console.log(`\nAcceptance criteria:\n${list(spec.acceptanceCriteria)}`);
    return confirm("\nAuthorize the agent to implement this?");
  }
  for (const entry of request.repos) console.log(`\nReady to publish ${entry.repo}: ${entry.branch}\nTitle: ${entry.title}\nChanged files:\n${list(entry.changedFiles)}`);
  return confirm("\nPush the branch(es) and open draft PR(s)?");
}

function ticketSource(values: Values): TicketSource {
  if (values.ticket) return { kind: "text", text: values.ticket };
  if (values["ticket-file"]) return { kind: "file", path: values["ticket-file"] };
  if (values.jira) return { kind: "jira", key: values.jira };
  if (values.issue) return { kind: "github", number: values.issue };
  throw new Error("Give a ticket with --ticket, --ticket-file, --jira or --issue");
}

async function resolveAll(values: Values): Promise<Array<Awaited<ReturnType<typeof resolveTarget>>>> {
  const repos = values.repo ?? [];
  if (repos.length === 0) throw new Error("--repo is required");
  if (repos.length > 1 && values.profile) throw new Error("--profile applies to a single repo; with several repos each profile is matched by repo name");
  const resolved = [];
  for (const repo of repos) resolved.push(await resolveTarget({ repo, profile: values.profile, profilesDir, workRoot }));
  const names = resolved.map((entry) => entry.target.name);
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicate) throw new Error(`Two repos are both named "${duplicate}"; rename one folder or give each a distinct profile name`);
  return resolved;
}

async function detect(values: Values) {
  for (const { target, detection, profileUsed } of await resolveAll(values)) {
    console.log(`# ${target.name} (${detection.ecosystems.join(", ") || "no ecosystem detected"}; profile ${profileUsed ? "applied" : "none"})`);
    detection.notes.forEach((note) => console.log(`# note: ${note}`));
    console.log(stringify(target));
  }
}

async function run(values: Values) {
  const maxRounds = Number(values["max-rounds"]);
  if (!Number.isInteger(maxRounds) || maxRounds < 0) throw new Error("--max-rounds must be a non-negative integer");

  const resolved = await resolveAll(values);
  const targets: TargetConfig[] = resolved.map((entry) => entry.target);
  resolved.forEach(({ target, detection }) => detection.notes.forEach((note) => console.log(`note [${target.name}]: ${note}`)));
  const ticket = await resolveTicket(ticketSource(values), targets[0].repoPath);

  const runId = `${targets.map((target) => target.name).join("+")}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const startedAt = new Date().toISOString();
  const runner = await createRunner(providerOf(values), promptsDir, {
    model: values.model,
    atlassianUrl: process.env.ATLASSIAN_MCP_URL,
    rememberAtlassian: values["remember-atlassian"],
    onSignIn: (url) => {
      console.log(`\nSign in to Atlassian to let the agent read the linked pages.\nOpening your browser; if nothing opens, visit:\n${url}\n`);
      openUrl(url);
    },
  });
  const graph = buildGraph(createRealPorts(targets, runner, { runId }));
  const config = { configurable: { thread_id: runId } };
  const publish: PublishMode = values.publish ? "yes" : values["no-publish"] ? "no" : "ask";
  const options = {
    skipE2e: Boolean(values["skip-e2e"]),
    publish,
    atlassian: !values["no-atlassian"],
    authorize: values.authorize ? ("yes" as const) : ("ask" as const),
    skipReadiness: Boolean(values["skip-readiness"]),
  };

  try {
    let result: WorkflowStateType = await graph.invoke({ ticket: ticket.text, jiraKey: ticket.jiraKey ?? "", maxRounds, options }, config);
    for (;;) {
      const pending = (result as { __interrupt__?: Array<{ value: AuthorizeRequest | PublishApprovalRequest }> }).__interrupt__;
      if (!pending?.length) break;
      result = await graph.invoke(new Command({ resume: await answer(pending[0].value) }), config);
    }
    const ledger = await writeLedger(runsDir, result, { runId, repos: targets.map((target) => target.name), startedAt, endedAt: new Date().toISOString() });
    console.log(`\nStatus: ${result.status}`);
    for (const [repo, state] of Object.entries(result.repos)) console.log(`${repo}: branch ${state.branch} | PR ${state.prUrl || "(none)"} | work copy ${state.repoPath}`);
    console.log(`Ledger: ${ledger}\n${result.log.map((line) => `  ${line}`).join("\n")}`);
    process.exitCode = result.status === "published" || result.status === "ready_for_review" ? 0 : 1;
  } finally {
    await runner.close();
  }
}

// Steps 1 and 2 only: read the ticket and say whether it is ready, without planning or changing anything.
async function check(values: Values) {
  const resolved = await resolveAll(values);
  const targets: TargetConfig[] = resolved.map((entry) => entry.target);
  const ticket = await resolveTicket(ticketSource(values), targets[0].repoPath);
  const runId = `check-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const runner = await createRunner(providerOf(values), promptsDir, {
    model: values.model,
    atlassianUrl: process.env.ATLASSIAN_MCP_URL,
    rememberAtlassian: values["remember-atlassian"],
    onSignIn: (url) => {
      console.log(`\nSign in to Atlassian to let the agent read the linked pages.\nOpening your browser; if nothing opens, visit:\n${url}\n`);
      openUrl(url);
    },
  });
  try {
    const graph = buildReadinessGraph(createRealPorts(targets, runner, { runId }));
    const options = { skipE2e: true, publish: "no" as const, atlassian: !values["no-atlassian"], authorize: "ask" as const, skipReadiness: false };
    const result = await graph.invoke({ ticket: ticket.text, jiraKey: ticket.jiraKey ?? "", options });
    console.log(result.log.map((line) => `  ${line}`).join("\n"));
    if (result.readiness?.summary) console.log(`\n${result.readiness.summary}`);
    process.exitCode = result.status === "needs_human" ? 1 : 0;
  } finally {
    await runner.close();
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, options: OPTIONS });
  if (command === "detect") return detect(values);
  if (command === "check") return check(values);
  if (command === "run") return run(values);
  console.error(USAGE);
  process.exit(2);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
