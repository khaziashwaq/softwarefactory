import { targetOf } from "../ports.js";
import type { Ports } from "../ports.js";
import type { RepoState, WorkflowStateType } from "../state.js";
import { headline } from "./headline.js";
import type { StateUpdate } from "./timed.js";

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");

export const branchName = (prefix: string, ticketKey: string, summary: string) =>
  [prefix, [ticketKey, slugify(summary)].filter(Boolean).join("-")].join("/");

// One worktree and branch per repo the spec says must change, in the spec's order.
export const createPrepareNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  if (!state.spec) throw new Error("prepare reached without a spec");
  const repos: Record<string, RepoState> = {};
  const log: string[] = [];
  for (const plan of state.spec.repoPlans) {
    const branch = branchName(targetOf(ports, plan.repo).branchPrefix, state.ticketKey, headline(state.spec.summary));
    const { repoPath, notes } = await ports.prepareWorkspace(plan.repo, branch);
    repos[plan.repo] = { repoPath, branch, changedFiles: [], checkResults: [], diff: "", commitSha: "", prUrl: "" };
    log.push(`prepare[${plan.repo}]: ${branch} in ${repoPath}`, ...notes.map((note) => `prepare[${plan.repo}]: ${note}`));
  }
  return { repos, log };
};
