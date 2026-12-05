import { buildTarget } from "../../src/config.js";
import type { TargetOverlay } from "../../src/config.js";
import { buildGraph } from "../../src/graph.js";
import type { AssessRequest, ContextRequest, ContextResult, E2eRequest, Ports } from "../../src/ports.js";
import type { CheckResult, E2eReport, Finding, PublishMode, RepoReadiness, ReviewerRole, Spec, TicketAssessment } from "../../src/state.js";

export const E2E_CONFIG = { startCommand: "serve", url: "http://localhost:3000", readyTimeoutSec: 5, entry: true };

export interface FakeRepo {
  name: string;
  plannedFiles?: string[];
  changedFiles?: string[];
  overlay?: TargetOverlay;
  // One entry per checks run of this repo; the last entry repeats once the list is exhausted.
  checkOutcomes?: boolean[];
}

export interface FakeOptions {
  // Several repos for a cross-repo ticket. Without it, the shorthand below describes one repo named "t".
  repos?: FakeRepo[];
  plannedFiles?: string[];
  changedFiles?: string[];
  overlay?: TargetOverlay;
  checkOutcomes?: boolean[];
  contract?: string;
  needsE2E?: boolean;
  // Answers a context request; throw to simulate a failed Atlassian sign-in.
  context?: (request: ContextRequest) => ContextResult;
  // Environment readiness per repo, and the model's judgement of the ticket.
  repoReadiness?: Record<string, Partial<Pick<RepoReadiness, "blockers" | "warnings">>>;
  assessment?: Partial<TicketAssessment>;
  findingsFor?: (role: ReviewerRole, round: number) => Array<Pick<Finding, "severity" | "title"> & { repo?: string }>;
  // One entry per browser run; the last entry repeats.
  e2eOutcomes?: Array<boolean | "not-run">;
  // Replaces the summary the fake browser agent returns, to test empty summaries.
  e2eSummary?: string;
  suspectedRepos?: string[];
  // Overrides what the planner returns, to test validation of a model's plan.
  planOverride?: (spec: Spec) => Spec;
}

const last = <T>(items: T[], index: number) => items[Math.min(index, items.length - 1)];
const nameOf = (repoPath: string) => repoPath.split("/").pop() ?? repoPath;

export function fakePorts(options: FakeOptions = {}) {
  const repos: FakeRepo[] = options.repos ?? [
    { name: "t", plannedFiles: options.plannedFiles, changedFiles: options.changedFiles, overlay: options.overlay, checkOutcomes: options.checkOutcomes },
  ];
  const planned = (repo: FakeRepo) => repo.plannedFiles ?? ["src/service/rounding.ts"];
  const e2eOutcomes = options.e2eOutcomes ?? [true];
  const targets = repos.map((repo) => buildTarget(repo.name, `/repo/${repo.name}`, { highRisk: [{ pattern: "^src/auth/", reason: "authentication code" }], ...repo.overlay }));

  const calls = {
    coder: [] as string[],
    coderDirs: [] as string[],
    branches: [] as string[],
    prepared: [] as Array<{ repo: string; branch: string }>,
    checks: 0,
    checksByRepo: {} as Record<string, number>,
    diffs: 0,
    diffsByRepo: {} as Record<string, number>,
    context: [] as ContextRequest[],
    repoChecks: [] as string[],
    assessments: [] as AssessRequest[],
    specInputs: [] as string[],
    reviews: [] as ReviewerRole[],
    reviewRepos: [] as string[][],
    e2e: 0,
    e2eRequests: [] as E2eRequest[],
    commits: [] as string[],
    commitRepos: [] as string[],
    published: [] as Array<{ repo: string; title: string; body: string }>,
    updated: [] as Array<{ repo: string; prUrl: string; body: string }>,
  };

  const ports: Ports = {
    repos: targets,
    readGuidance: async () => "guidance",
    gatherContext: async (request) => {
      calls.context.push(request);
      return options.context ? options.context(request) : { documents: [], unreadable: [] };
    },
    checkRepo: async (repo): Promise<RepoReadiness> => {
      calls.repoChecks.push(repo);
      return { repo, blockers: [], warnings: [], ...options.repoReadiness?.[repo] };
    },
    assessTicket: async (request): Promise<TicketAssessment> => {
      calls.assessments.push(request);
      return { verdict: "ready", hasAcceptanceCriteria: true, scope: "small", blockingQuestions: [], warnings: [], summary: "Clear ticket.", ...options.assessment };
    },
    proposeSpec: async (ticket): Promise<Spec> => {
      calls.specInputs.push(ticket);
      const spec: Spec = {
        summary: "Fix grade rounding. Extra detail.",
        workspaces: repos.map((repo) => repo.name),
        acceptanceCriteria: ["rounds half up"],
        testPlan: ["add rounding case"],
        needsE2E: options.needsE2E ?? false,
        e2eScenarios: options.needsE2E ? ["open the grade page and see 2.5 rounded to 3"] : [],
        repoPlans: repos.map((repo) => ({ repo: repo.name, summary: `change ${repo.name}`, plannedFiles: planned(repo), testPlan: ["add a case"] })),
        contract: options.contract ?? "",
      };
      return options.planOverride ? options.planOverride(spec) : spec;
    },
    prepareWorkspace: async (repo, branch) => {
      calls.branches.push(branch);
      calls.prepared.push({ repo, branch });
      return { repoPath: `/work/${repo}`, notes: ["fake worktree"] };
    },
    runCoder: async ({ prompt, workingDirectory }) => {
      calls.coder.push(prompt);
      calls.coderDirs.push(workingDirectory);
    },
    changedFiles: async (repo) => {
      const entry = repos.find((candidate) => candidate.name === repo)!;
      return entry.changedFiles ?? planned(entry);
    },
    runChecks: async (repo): Promise<CheckResult[]> => {
      const entry = repos.find((candidate) => candidate.name === repo)!;
      const index = calls.checksByRepo[repo] ?? 0;
      const passed = last(entry.checkOutcomes ?? [true], index);
      calls.checks += 1;
      calls.checksByRepo[repo] = index + 1;
      return [{ name: "jest", passed, output: passed ? "" : `${repo}: expected 2 received 1` }];
    },
    diff: async (repo) => {
      calls.diffs += 1;
      calls.diffsByRepo[repo] = (calls.diffsByRepo[repo] ?? 0) + 1;
      return `diff --git a/${repo}-file b/${repo}-file`;
    },
    review: async ({ role, round, repos: reviewed }) => {
      calls.reviews.push(role);
      calls.reviewRepos.push(reviewed.map((entry) => entry.repo));
      return (options.findingsFor?.(role, round) ?? []).map((finding) => ({
        ...finding,
        repo: finding.repo ?? repos[0].name,
        reviewer: role,
        detail: `${finding.title} detail`,
        round,
      }));
    },
    runE2e: async (request): Promise<E2eReport> => {
      calls.e2eRequests.push(request);
      const outcome = last(e2eOutcomes, calls.e2e);
      calls.e2e += 1;
      if (outcome === "not-run") return { ran: false, passed: true, summary: "not run: dev server did not start", scenarios: [], screenshots: [], suspectedRepos: [] };
      return {
        ran: true,
        passed: outcome,
        summary: options.e2eSummary ?? (outcome ? "all scenarios passed" : "1 scenario failed"),
        scenarios: [{ name: "rounding shown", passed: outcome, notes: outcome ? "ok" : "page showed 2 instead of 3" }],
        screenshots: [],
        suspectedRepos: outcome ? [] : (options.suspectedRepos ?? []),
      };
    },
    commit: async (repo, _repoPath, message) => {
      calls.commits.push(message);
      calls.commitRepos.push(repo);
      return `abc123def456-${repo}`;
    },
    publish: async ({ repoPath, title, body }) => {
      calls.published.push({ repo: nameOf(repoPath), title, body });
      return `https://github.com/acme/${nameOf(repoPath)}/pull/${7 + calls.published.length - 1}`;
    },
    updatePrBody: async ({ repoPath, prUrl, body }) => {
      calls.updated.push({ repo: nameOf(repoPath), prUrl, body });
    },
  };
  return { ports, calls };
}

export interface RunInput {
  ticket?: string;
  jiraKey?: string;
  maxRounds?: number;
  publish?: PublishMode;
  skipE2e?: boolean;
  atlassian?: boolean;
  // Tests pre-approve by default so the stages under test run; the authorize gate has its own tests.
  authorize?: "ask" | "yes";
  skipReadiness?: boolean;
}

export const startState = ({
  ticket = "IB-123 grade rounding bug",
  jiraKey = "",
  maxRounds = 3,
  publish = "yes",
  skipE2e = false,
  atlassian = true,
  authorize = "yes",
  skipReadiness = false,
}: RunInput = {}) => ({
  ticket,
  jiraKey,
  maxRounds,
  options: { skipE2e, publish, atlassian, authorize, skipReadiness },
});

export const run = (ports: Ports, threadId: string, input: RunInput = {}) =>
  buildGraph(ports).invoke(startState(input), { configurable: { thread_id: threadId } });

export const interrupts = (result: unknown) => (result as { __interrupt__?: Array<{ value: { kind: string } }> }).__interrupt__ ?? [];
