import { Annotation } from "@langchain/langgraph";
import type { Severity } from "./config.js";
import type { RiskAssessment } from "./gates/risk.js";

// What one repository must change. A ticket that spans frontend and backend has one plan per repo.
export interface RepoPlan {
  repo: string;
  summary: string;
  plannedFiles: string[];
  testPlan: string[];
}

export interface Spec {
  summary: string;
  workspaces: string[];
  acceptanceCriteria: string[];
  testPlan: string[];
  // True when the change is observable in a browser and worth driving with Playwright.
  needsE2E: boolean;
  e2eScenarios: string[];
  // Ordered so that providers (for example an API) come before their consumers.
  repoPlans: RepoPlan[];
  // The interface the repos share (endpoints, fields, payloads); empty when only one repo changes.
  contract: string;
}

export interface CheckResult {
  name: string;
  passed: boolean;
  output: string;
}

export type ReviewerRole = "security" | "quality" | "frontend";

export interface Finding {
  repo: string;
  reviewer: ReviewerRole;
  severity: Severity;
  file?: string;
  title: string;
  detail: string;
  // Fix attempts used when the finding was raised; triage only acts on the current round.
  round: number;
}

export interface E2eScenarioResult {
  name: string;
  passed: boolean;
  notes: string;
}

export interface E2eReport {
  ran: boolean;
  passed: boolean;
  summary: string;
  scenarios: E2eScenarioResult[];
  screenshots: string[];
  // Repos the failure most likely lives in; empty means unknown, so every repo is asked to look.
  suspectedRepos: string[];
}

export type RunStatus = "running" | "ready_for_review" | "published" | "rejected" | "needs_human";
export type PublishMode = "ask" | "yes" | "no";

export interface RunOptions {
  skipE2e: boolean;
  publish: PublishMode;
  // Read linked Jira/Confluence content through the Atlassian MCP server.
  atlassian: boolean;
  // "yes" pre-approves low and medium risk plans; high risk always asks a human.
  authorize: "ask" | "yes";
  skipReadiness: boolean;
}

export type TicketScope = "small" | "medium" | "large" | "unclear";

// A model's judgement of whether the ticket is specified well enough to implement.
export interface TicketAssessment {
  verdict: "ready" | "needs_clarification";
  hasAcceptanceCriteria: boolean;
  scope: TicketScope;
  // Questions that must be answered before anyone could implement this correctly.
  blockingQuestions: string[];
  warnings: string[];
  summary: string;
}

// What the environment looks like for one repo, before any work starts.
export interface RepoReadiness {
  repo: string;
  blockers: string[];
  warnings: string[];
}

export interface ReadinessReport {
  verdict: "ready" | "warnings" | "blocked";
  blockers: string[];
  warnings: string[];
  summary: string;
  hasAcceptanceCriteria: boolean;
  scope: TicketScope;
}

// A document pulled in from outside the ticket, such as a linked Confluence spec.
export interface ContextDocument {
  // The URL as it appears in the ticket, when the document was fetched because of a link.
  requestedUrl?: string;
  url: string;
  title: string;
  kind: "confluence" | "jira" | "other";
  content: string;
}

export interface UnreadableLink {
  url: string;
  reason: string;
}

export interface StageTiming {
  stage: string;
  ms: number;
}

// Everything the run knows about one repository's working copy.
export interface RepoState {
  repoPath: string;
  branch: string;
  changedFiles: string[];
  checkResults: CheckResult[];
  // Snapshot of the change taken once per round, so parallel reviewers never touch git themselves.
  diff: string;
  commitSha: string;
  prUrl: string;
}

const replace = <T>(initial: T) => Annotation<T>({ reducer: (_current, update) => update, default: () => initial });
const append = <T>() => Annotation<T[]>({ reducer: (current, update) => current.concat(update), default: () => [] });

export const WorkflowState = Annotation.Root({
  ticket: replace(""),
  ticketKey: replace(""),
  // Set when the ticket was only referenced by key, so its content must be read through Atlassian.
  jiraKey: replace(""),
  options: replace<RunOptions>({ skipE2e: false, publish: "ask", atlassian: true, authorize: "ask", skipReadiness: false }),
  context: replace<ContextDocument[]>([]),
  readiness: replace<ReadinessReport | null>(null),
  // Who approved the plan: "human", "flag" (--authorize on a low/medium plan) or empty if never approved.
  authorizedBy: replace(""),
  spec: replace<Spec | null>(null),
  risk: replace<RiskAssessment | null>(null),
  // Keyed by repo name; insertion order follows the spec's repo order.
  repos: replace<Record<string, RepoState>>({}),
  findings: append<Finding>(),
  e2e: replace<E2eReport | null>(null),
  publishApproved: replace(false),
  // Counts fix attempts across every stage and repo so no combination of failures can loop forever.
  round: replace(0),
  maxRounds: replace(3),
  status: replace<RunStatus>("running"),
  log: append<string>(),
  timings: append<StageTiming>(),
});

export type WorkflowStateType = typeof WorkflowState.State;

export const repoNames = (state: Pick<WorkflowStateType, "repos">) => Object.keys(state.repos);
