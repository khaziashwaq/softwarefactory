import type { Severity, TargetConfig } from "../config.js";
import type { Finding, RepoState, RunOptions, Spec, WorkflowStateType } from "../state.js";

export type AfterChecks = "code" | "review" | "handoff";
export type AfterTriage = "code" | "e2e" | "commit" | "handoff";
export type AfterE2e = "code" | "commit" | "handoff";

type Budget = Pick<WorkflowStateType, "round" | "maxRounds">;
type Repos = Record<string, RepoState>;
type RouteTarget = Pick<TargetConfig, "name" | "e2e" | "uiPattern" | "fixSeverities">;

const hasRoundsLeft = ({ round, maxRounds }: Budget) => round < maxRounds;

export const failedChecks = (repos: Repos) =>
  Object.entries(repos).flatMap(([repo, state]) => state.checkResults.filter((result) => !result.passed).map((result) => ({ repo, ...result })));

export const checksPassed = (repos: Repos) => failedChecks(repos).length === 0;

// Findings from earlier rounds were either fixed or re-raised, so only the current round counts.
// Each finding is judged by the severity threshold of the repo it belongs to.
export function openFindings(findings: Finding[], round: number, severitiesFor: (repo: string) => Severity[]): Finding[] {
  return findings.filter((finding) => finding.round === round && severitiesFor(finding.repo).includes(finding.severity));
}

export const severitiesOf = (targets: Array<Pick<TargetConfig, "name" | "fixSeverities">>) => (repo: string) =>
  targets.find((target) => target.name === repo)?.fixSeverities ?? ["high", "medium"];

export function routeAfterChecks(state: Pick<WorkflowStateType, "repos"> & Budget): AfterChecks {
  if (checksPassed(state.repos)) return "review";
  return hasRoundsLeft(state) ? "code" : "handoff";
}

// The browser stage needs at least one repo that can serve an app, and a user-visible change somewhere.
export function wantsE2e(spec: Spec, options: RunOptions, repos: Repos, targets: RouteTarget[]): boolean {
  if (options.skipE2e || !targets.some((target) => target.e2e)) return false;
  const uiChanged = targets.some((target) => {
    const uiPattern = new RegExp(target.uiPattern, "i");
    return (repos[target.name]?.changedFiles ?? []).some((file) => uiPattern.test(file));
  });
  return spec.needsE2E || uiChanged;
}

export function routeAfterTriage(state: WorkflowStateType, targets: RouteTarget[]): AfterTriage {
  if (openFindings(state.findings, state.round, severitiesOf(targets)).length > 0) {
    return hasRoundsLeft(state) ? "code" : "handoff";
  }
  if (!state.spec) return "commit";
  return wantsE2e(state.spec, state.options, state.repos, targets) ? "e2e" : "commit";
}

export function routeAfterE2e(state: Pick<WorkflowStateType, "e2e"> & Budget): AfterE2e {
  if (!state.e2e || state.e2e.passed) return "commit";
  return hasRoundsLeft(state) ? "code" : "handoff";
}
