import { interrupt } from "@langchain/langgraph";
import { severitiesOf } from "../gates/routing.js";
import type { Ports } from "../ports.js";
import type { RepoState, WorkflowStateType } from "../state.js";
import { prTitle, renderPrBody } from "./prBody.js";
import type { RelatedPr } from "./prBody.js";
import type { StateUpdate } from "./timed.js";

export interface PublishApprovalRequest {
  kind: "publish_approval";
  repos: Array<{ repo: string; branch: string; title: string; changedFiles: string[] }>;
}

const changedRepos = (state: WorkflowStateType) => Object.entries(state.repos).filter(([, current]) => current.changedFiles.length > 0);

// A repo the spec planned may end up unchanged; only repos with changes are committed.
export const createCommitNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  const changed = changedRepos(state);
  if (changed.length === 0) return { status: "needs_human", log: ["commit: the coder changed no repository; nothing to commit"] };
  const repos: Record<string, RepoState> = { ...state.repos };
  const log: string[] = [];
  for (const [repo, current] of changed) {
    const sha = await ports.commit(repo, current.repoPath, prTitle(state, repo) || current.branch);
    repos[repo] = { ...current, commitSha: sha };
    log.push(`commit[${repo}]: ${sha.slice(0, 8)} on ${current.branch}`);
  }
  for (const [repo, current] of Object.entries(state.repos)) if (current.changedFiles.length === 0) log.push(`commit[${repo}]: no changes, skipped`);
  return { repos, log };
};

export const routeAfterCommit = (state: Pick<WorkflowStateType, "status">) => (state.status === "needs_human" ? "end" : "publish_gate");

// Pushing and opening PRs leave the machine, so they need an explicit yes (flag or prompt).
export const createPublishGateNode = () => async (state: WorkflowStateType): Promise<StateUpdate> => {
  if (state.options.publish === "yes") return { publishApproved: true, log: ["publish_gate: approved by flag"] };
  if (state.options.publish === "no") return { publishApproved: false, log: ["publish_gate: publishing disabled by flag"] };
  const request: PublishApprovalRequest = {
    kind: "publish_approval",
    repos: changedRepos(state).map(([repo, current]) => ({ repo, branch: current.branch, title: prTitle(state, repo), changedFiles: current.changedFiles })),
  };
  const approved = interrupt(request) as boolean;
  return { publishApproved: approved, log: [`publish_gate: ${approved ? "approved" : "declined"} by human`] };
};

export const routeAfterPublishGate = (state: Pick<WorkflowStateType, "publishApproved">) => (state.publishApproved ? "publish" : "finish");

// Opens one draft PR per changed repo, then edits the earlier ones so every PR links to all the others.
export const createPublishNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  const severitiesFor = severitiesOf(ports.repos);
  const order = (state.spec?.repoPlans ?? []).map((plan) => plan.repo).filter((repo) => state.repos[repo]?.commitSha);
  const repos: Record<string, RepoState> = { ...state.repos };
  const created: RelatedPr[] = [];
  const log: string[] = [];

  for (const repo of order) {
    const current = repos[repo];
    const target = ports.repos.find((entry) => entry.name === repo)!;
    const url = await ports.publish({
      repoPath: current.repoPath,
      branch: current.branch,
      baseBranch: target.baseBranch,
      title: prTitle(state, repo) || current.branch,
      body: renderPrBody({ ...state, repos }, repo, severitiesFor, created),
    });
    repos[repo] = { ...current, prUrl: url };
    created.push({ repo, url });
    log.push(`publish[${repo}]: draft PR ${url}`);
  }

  if (created.length > 1) {
    for (const { repo, url } of created.slice(0, -1)) {
      const related = created.filter((entry) => entry.repo !== repo);
      await ports.updatePrBody({ repoPath: repos[repo].repoPath, prUrl: url, body: renderPrBody({ ...state, repos }, repo, severitiesFor, related) });
    }
    log.push("publish: cross-linked the pull requests");
  }
  return { repos, log };
};

export const finishNode = async (state: WorkflowStateType): Promise<StateUpdate> => {
  const prs = Object.values(state.repos).filter((current) => current.prUrl);
  return prs.length > 0
    ? { status: "published", log: [`finish: ${prs.length} draft PR(s) opened; human review is the final gate`] }
    : { status: "ready_for_review", log: ["finish: committed locally; not published"] };
};

export const handoffNode = async (state: WorkflowStateType): Promise<StateUpdate> => ({
  status: "needs_human",
  log: [
    `handoff: round budget spent (${state.maxRounds}); work left uncommitted in:`,
    ...Object.entries(state.repos).map(([repo, current]) => `  ${repo}: ${current.repoPath} (branch ${current.branch})`),
  ],
});
