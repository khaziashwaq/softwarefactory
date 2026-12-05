import type { TargetConfig } from "./config.js";
import type { AtlassianLink } from "./tools/atlassianLinks.js";
import type { CheckResult, ContextDocument, E2eReport, Finding, RepoReadiness, ReviewerRole, Spec, TicketAssessment, UnreadableLink } from "./state.js";

export interface AgentRequest {
  role: string;
  prompt: string;
  workingDirectory: string;
}

export interface ContextRequest {
  ticket: string;
  links: AtlassianLink[];
  jiraKey: string;
  workingDirectory: string;
}

export interface ContextResult {
  documents: ContextDocument[];
  unreadable: UnreadableLink[];
}

export interface ReviewedRepo {
  repo: string;
  repoPath: string;
  diff: string;
}

export interface ReviewRequest {
  role: ReviewerRole;
  guidance: string;
  spec: Spec;
  // Every repo's diff together, so a reviewer can catch mismatches between repos.
  repos: ReviewedRepo[];
  round: number;
}

export interface E2eService {
  repo: string;
  url: string;
  // The browser opens entry services; the others are only started and awaited.
  entry: boolean;
}

export interface E2eRequest {
  spec: Spec;
  services: E2eService[];
  notes: string;
  repoPaths: Record<string, string>;
}

export interface PublishRequest {
  repoPath: string;
  branch: string;
  baseBranch: string;
  title: string;
  body: string;
}

export interface AssessRequest {
  // The ticket plus any linked documents already fetched.
  ticket: string;
  guidance: string;
}

// Everything the graph needs from the outside world. Real implementations live in src/tools and
// src/llm; tests pass fakes so loops, gates and routing run without a model, a repo or a network.
export interface Ports {
  // Every repository in this run; the first is the primary one.
  repos: TargetConfig[];
  readGuidance(): Promise<string>;
  // Reads linked Jira/Confluence content (needs a human to sign in to Atlassian in the browser).
  gatherContext(request: ContextRequest): Promise<ContextResult>;
  // Environment readiness for one repo: reachable base branch, runnable checks, pinned Node.
  checkRepo(repo: string): Promise<RepoReadiness>;
  // Judges whether the ticket is specified well enough to implement.
  assessTicket(request: AssessRequest): Promise<TicketAssessment>;
  proposeSpec(ticket: string, guidance: string): Promise<Spec>;
  // Creates an isolated working copy on a new branch and returns its path.
  prepareWorkspace(repo: string, branch: string): Promise<{ repoPath: string; notes: string[] }>;
  runCoder(request: AgentRequest): Promise<void>;
  changedFiles(repo: string, repoPath: string): Promise<string[]>;
  runChecks(repo: string, repoPath: string, changedFiles: string[]): Promise<CheckResult[]>;
  diff(repo: string, repoPath: string): Promise<string>;
  review(request: ReviewRequest): Promise<Finding[]>;
  runE2e(request: E2eRequest): Promise<E2eReport>;
  commit(repo: string, repoPath: string, message: string): Promise<string>;
  publish(request: PublishRequest): Promise<string>;
  updatePrBody(request: { repoPath: string; prUrl: string; body: string }): Promise<void>;
}

export const targetOf = (ports: Pick<Ports, "repos">, repo: string): TargetConfig => {
  const target = ports.repos.find((entry) => entry.name === repo);
  if (!target) throw new Error(`Unknown repository "${repo}"; known: ${ports.repos.map((entry) => entry.name).join(", ")}`);
  return target;
};
