import type { Severity } from "../config.js";
import { openFindings } from "../gates/routing.js";
import type { Finding, WorkflowStateType } from "../state.js";

const describeFinding = (finding: Finding) =>
  `- [${finding.severity}] (${finding.reviewer}) ${finding.file ? `${finding.file}: ` : ""}${finding.title}\n  ${finding.detail}`;

// Collects what the next coding attempt in one repo must address, in priority order: its broken
// checks first, then reviewer findings about it, then a failed browser run. Empty means that repo
// needs no further work.
export function collectFeedback(state: WorkflowStateType, repo: string, severitiesFor: (repo: string) => Severity[]): string[] {
  const failedChecks = (state.repos[repo]?.checkResults ?? []).filter((result) => !result.passed);
  if (failedChecks.length > 0) {
    return [`These checks failed:\n\n${failedChecks.map((result) => `### ${result.name}\n${result.output}`).join("\n\n")}`];
  }
  const sections: string[] = [];
  const findings = openFindings(state.findings, state.round, severitiesFor).filter((finding) => finding.repo === repo);
  if (findings.length > 0) sections.push(`Reviewers raised these findings. Fix each one or explain why it does not apply:\n\n${findings.map(describeFinding).join("\n")}`);
  const { e2e } = state;
  if (e2e && !e2e.passed && (e2e.suspectedRepos.length === 0 || e2e.suspectedRepos.includes(repo))) {
    const failed = e2e.scenarios.filter((scenario) => !scenario.passed).map((scenario) => `- ${scenario.name}: ${scenario.notes}`);
    sections.push(`The browser run failed (${e2e.summary}). If the cause is in another repository, change nothing here and say so.\n${failed.join("\n")}`);
  }
  return sections;
}
