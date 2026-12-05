import type { Ports } from "../ports.js";
import type { RepoState, WorkflowStateType } from "../state.js";
import type { StateUpdate } from "./timed.js";

export const createChecksNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  const repos: Record<string, RepoState> = {};
  const log: string[] = [];
  // Sequential: repos may share machine resources such as ports, caches and the Node version.
  for (const [repo, current] of Object.entries(state.repos)) {
    const changedFiles = await ports.changedFiles(repo, current.repoPath);
    const checkResults = await ports.runChecks(repo, current.repoPath, changedFiles);
    const diff = await ports.diff(repo, current.repoPath);
    repos[repo] = { ...current, changedFiles, checkResults, diff };
    const failed = checkResults.filter((result) => !result.passed).map((result) => result.name);
    log.push(failed.length ? `checks[${repo}]: failed ${failed.join(", ")}` : `checks[${repo}]: all ${checkResults.length} passed`);
  }
  // Code changed, so any earlier browser result no longer describes the current trees.
  return { repos, e2e: null, log };
};
