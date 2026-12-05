import type { Severity } from "../config.js";
import { openFindings } from "../gates/routing.js";
import type { WorkflowStateType } from "../state.js";
import { headline } from "./headline.js";

export interface RelatedPr {
  repo: string;
  url: string;
}

const bullets = (items: string[]) => (items.length ? items.map((item) => `- ${item}`).join("\n") : "- none");

// The PR body is rendered from run state, not written by a model, so it always matches what ran.
export function renderPrBody(state: WorkflowStateType, repo: string, severitiesFor: (repo: string) => Severity[], related: RelatedPr[] = []): string {
  const spec = state.spec;
  const plan = spec?.repoPlans.find((entry) => entry.repo === repo);
  const passedChecks = (state.repos[repo]?.checkResults ?? []).filter((result) => result.passed).map((result) => result.name);
  const mine = state.findings.filter((finding) => finding.repo === repo && finding.round === state.round);
  const blocking = openFindings(state.findings, state.round, severitiesFor).filter((finding) => finding.repo === repo);
  const notes = mine.filter((finding) => !blocking.includes(finding));
  const multi = (spec?.repoPlans.length ?? 1) > 1;
  const sections = [
    `${state.ticketKey ? `Ticket: ${state.ticketKey}\n\n` : ""}${spec?.summary ?? ""}${multi && plan ? `\n\nThis repository (${repo}): ${plan.summary}` : ""}`,
    ...(related.length > 0 ? [`## Related pull requests\nThis change spans several repositories; review and merge them together.\n${bullets(related.map((entry) => `${entry.repo}: ${entry.url}`))}`] : []),
    ...(spec?.contract ? [`## Contract between repositories\n${spec.contract}`] : []),
    `## Acceptance criteria\n${bullets(spec?.acceptanceCriteria ?? [])}`,
    `## Risk\n${state.risk ? `${state.risk.tier} (${state.risk.reasons.join("; ")})` : "not assessed"}`,
    `## Readiness and authorization\n- Readiness check: ${state.readiness ? `${state.readiness.verdict} (scope ${state.readiness.scope}, acceptance criteria ${state.readiness.hasAcceptanceCriteria ? "present" : "missing"})` : "not run"}\n- Authorized by: ${state.authorizedBy || "not recorded"}${state.readiness?.warnings.length ? `\n- Warnings the engineer saw:\n${state.readiness.warnings.map((warning) => `  - ${warning}`).join("\n")}` : ""}`,
    `## Automated checks\n${bullets(passedChecks)}`,
    `## Review\n- Fix attempts used: ${state.round}/${state.maxRounds}\n- Blocking findings still open: ${blocking.length}\n${notes.length ? `- Non-blocking notes:\n${notes.map((finding) => `  - [${finding.severity}] (${finding.reviewer}) ${finding.title}`).join("\n")}` : "- No non-blocking notes"}`,
    state.e2e?.ran
      ? `## Browser verification\n${state.e2e.summary}\n${bullets(state.e2e.scenarios.map((scenario) => `${scenario.passed ? "pass" : "FAIL"}: ${scenario.name}`))}`
      : `## Browser verification\n${state.e2e ? state.e2e.summary : "Not run."}`,
    "Opened as a draft by agent-workflow. A human must review before merge.",
  ];
  return sections.join("\n\n");
}

export const prTitle = (state: Pick<WorkflowStateType, "ticketKey" | "spec">, repo?: string) => {
  const base = [state.ticketKey, state.spec ? headline(state.spec.summary) : ""].filter(Boolean).join(": ");
  return repo && (state.spec?.repoPlans.length ?? 1) > 1 ? `${base} [${repo}]` : base;
};
