import { severitiesOf } from "../gates/routing.js";
import type { Ports } from "../ports.js";
import type { RepoPlan, Spec, WorkflowStateType } from "../state.js";
import { collectFeedback } from "./feedback.js";
import type { StateUpdate } from "./timed.js";

const MAX_PROVIDER_DIFF_CHARS = 20_000;

const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n");

export interface PriorChange {
  repo: string;
  diff: string;
}

export function buildCodePrompt(spec: Spec, plan: RepoPlan, feedback: string[], prior: PriorChange[]): string {
  const others = spec.repoPlans.filter((entry) => entry.repo !== plan.repo);
  const sections = [
    `Implement your part of this change in the repository you are in (${plan.repo}).\n\nOverall change: ${spec.summary}\nYour part: ${plan.summary}`,
    `Acceptance criteria for the whole change:\n${list(spec.acceptanceCriteria)}`,
    `Planned files in ${plan.repo} (stay within these unless a test or direct caller requires more):\n${list(plan.plannedFiles)}`,
    `Test plan for ${plan.repo}:\n${list(plan.testPlan)}`,
  ];
  if (spec.contract) sections.push(`Shared contract between the repositories. Follow it exactly so the repos agree:\n${spec.contract}`);
  if (others.length > 0) sections.push(`Other repositories changing in this ticket: ${others.map((entry) => `${entry.repo} (${entry.summary})`).join("; ")}. You can only edit ${plan.repo}.`);
  for (const change of prior) {
    const diff = change.diff.length > MAX_PROVIDER_DIFF_CHARS ? `${change.diff.slice(0, MAX_PROVIDER_DIFF_CHARS)}\n[truncated]` : change.diff;
    sections.push(`Already implemented in ${change.repo}; build against exactly this:\n${diff}`);
  }
  if (feedback.length > 0) sections.push(`This is a fix attempt. ${feedback.join("\n\n")}`);
  return sections.join("\n\n");
}

// Repos are coded one at a time in the spec's order, so a consumer is written against the provider's
// real diff, not against a description of it. A fix pass only revisits repos that have feedback.
export const createCodeNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  if (!state.spec) throw new Error("code reached without a spec");
  const { repoPlans } = state.spec;
  const severitiesFor = severitiesOf(ports.repos);
  const feedback = Object.fromEntries(repoPlans.map((plan) => [plan.repo, collectFeedback(state, plan.repo, severitiesFor)]));
  const isFix = Object.values(feedback).some((items) => items.length > 0);
  const round = isFix ? state.round + 1 : state.round;

  // Latest diff per repo: fresh for repos coded in this pass, from the last checks run otherwise.
  const diffs: Record<string, string> = Object.fromEntries(Object.entries(state.repos).map(([repo, current]) => [repo, current.diff]));
  const log: string[] = [];
  for (const [index, plan] of repoPlans.entries()) {
    if (isFix && feedback[plan.repo].length === 0) continue;
    const { repoPath } = state.repos[plan.repo];
    const prior = repoPlans.slice(0, index).map((earlier) => ({ repo: earlier.repo, diff: diffs[earlier.repo] })).filter((change) => change.diff);
    await ports.runCoder({ role: "coder", prompt: buildCodePrompt(state.spec, plan, feedback[plan.repo], prior), workingDirectory: repoPath });
    log.push(isFix ? `code[${plan.repo}]: fix attempt ${round}/${state.maxRounds}` : `code[${plan.repo}]: initial implementation`);
    if (index < repoPlans.length - 1) diffs[plan.repo] = await ports.diff(plan.repo, repoPath);
  }
  return { round, log };
};
