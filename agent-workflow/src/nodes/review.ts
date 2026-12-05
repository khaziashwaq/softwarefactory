import { openFindings, severitiesOf } from "../gates/routing.js";
import type { Ports, ReviewedRepo } from "../ports.js";
import type { ReviewerRole, WorkflowStateType } from "../state.js";
import type { StateUpdate } from "./timed.js";

export const REVIEWERS: ReviewerRole[] = ["security", "quality", "frontend"];

const truncate = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}\n[diff truncated at ${limit} characters]` : text;

const hasUiChange = (ports: Ports, state: WorkflowStateType) =>
  ports.repos.some((target) => {
    const uiPattern = new RegExp(target.uiPattern, "i");
    return (state.repos[target.name]?.changedFiles ?? []).some((file) => uiPattern.test(file));
  });

export const createReviewNode = (ports: Ports, role: ReviewerRole) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  if (!state.spec) throw new Error(`review_${role} reached without a spec`);
  if (role === "frontend" && !hasUiChange(ports, state)) return { log: ["review_frontend: skipped, no UI files changed"] };

  const repos: ReviewedRepo[] = Object.entries(state.repos)
    .filter(([, current]) => current.diff)
    .map(([repo, current]) => ({ repo, repoPath: current.repoPath, diff: truncate(current.diff, ports.repos.find((target) => target.name === repo)?.maxDiffChars ?? 60_000) }));
  const findings = await ports.review({ role, guidance: await ports.readGuidance(), spec: state.spec, repos, round: state.round });

  // A finding must point at a repo of this run to be routable; otherwise it goes to the primary repo.
  const known = new Set(Object.keys(state.repos));
  const fallback = Object.keys(state.repos)[0];
  const tagged = findings.map((finding) => ({ ...finding, reviewer: role, round: state.round, repo: known.has(finding.repo) ? finding.repo : fallback }));
  return { findings: tagged, log: [`review_${role}: ${tagged.length} finding(s)`] };
};

// Join point for the parallel reviewers; routing happens on the findings gathered so far.
export const createTriageNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  const open = openFindings(state.findings, state.round, severitiesOf(ports.repos));
  const byRepo = [...new Set(open.map((finding) => finding.repo))].join(", ");
  return { log: [open.length ? `triage: ${open.length} finding(s) to fix in ${byRepo}` : "triage: no blocking findings"] };
};
