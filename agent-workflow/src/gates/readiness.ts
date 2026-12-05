import type { ReadinessReport, RepoReadiness, TicketAssessment } from "../state.js";

// Merges the environment checks and the ticket assessment into one verdict. Anything that would make
// the run pointless or unsafe is a blocker; anything an engineer can decide to live with is a warning.
export function buildReadiness(repos: RepoReadiness[], assessment: TicketAssessment): ReadinessReport {
  const multi = repos.length > 1;
  const label = (repo: string, text: string) => (multi ? `${repo}: ${text}` : text);

  const blockers = [
    ...repos.flatMap((entry) => entry.blockers.map((text) => label(entry.repo, text))),
    ...(assessment.verdict === "needs_clarification"
      ? assessment.blockingQuestions.length > 0
        ? assessment.blockingQuestions.map((question) => `Ticket needs clarification: ${question}`)
        : ["Ticket needs clarification, but no specific question was given"]
      : []),
  ];

  const warnings = [
    ...repos.flatMap((entry) => entry.warnings.map((text) => label(entry.repo, text))),
    ...(assessment.hasAcceptanceCriteria ? [] : ["The ticket has no explicit acceptance criteria; the spec will have to derive them"]),
    ...(assessment.scope === "large" ? ["The scope looks large; consider splitting the ticket"] : []),
    ...(assessment.scope === "unclear" ? ["The scope is unclear from the ticket"] : []),
    ...assessment.warnings,
  ];

  return {
    verdict: blockers.length > 0 ? "blocked" : warnings.length > 0 ? "warnings" : "ready",
    blockers,
    warnings,
    summary: assessment.summary,
    hasAcceptanceCriteria: assessment.hasAcceptanceCriteria,
    scope: assessment.scope,
  };
}

export const formatReadiness = (report: ReadinessReport): string[] => [
  `readiness: ${report.verdict} (scope ${report.scope}, acceptance criteria ${report.hasAcceptanceCriteria ? "present" : "missing"})`,
  ...report.blockers.map((text) => `readiness: BLOCKER ${text}`),
  ...report.warnings.map((text) => `readiness: warning ${text}`),
];
