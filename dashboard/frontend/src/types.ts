export interface Spec {
  summary: string;
  acceptanceCriteria: string[];
  testPlan: string[];
  contract: string;
  repoPlans: Array<{ repo: string; summary: string; plannedFiles: string[]; testPlan: string[] }>;
}
export interface Readiness {
  verdict: string;
  summary: string;
  warnings: string[];
  blockers: string[];
}
export type Approval = { id: string } & (
  | { kind: "authorize"; ticketKey: string; spec: Spec; tier: string; reasons: string[]; readiness: Readiness | null }
  | { kind: "publish_approval"; repos: Array<{ repo: string; branch: string; title: string; changedFiles: string[] }> }
);
export interface WorkflowState {
  ticketKey: string;
  ticket: string;
  spec: Spec | null;
  readiness: Readiness | null;
  risk: { tier: string; reasons: string[] } | null;
  round: number;
  maxRounds: number;
  log: string[];
  timings: Array<{ stage: string; ms: number }>;
  findings: Array<{ repo: string; reviewer: string; severity: string; title: string; detail: string; file?: string; round: number }>;
  repos: Record<string, {
    repoPath: string; branch: string; prUrl: string; commitSha: string; changedFiles: string[];
    checkResults: Array<{ name: string; passed: boolean; output: string }>;
  }>;
  e2e: null | { ran: boolean; passed: boolean; summary: string; scenarios: Array<{ name: string; passed: boolean; notes: string }>; screenshots: string[] };
}
export interface RunSummary {
  id: string;
  request: {
    repos: string[]; provider: "copilot" | "claude"; model?: string;
    ticket: { kind: "text"; text: string } | { kind: "jira"; key: string } | { kind: "github"; number: string };
  };
  createdAt: string;
  updatedAt: string;
  revision: number;
  status: string;
  stage: string;
}
export interface Run extends RunSummary {
  state: WorkflowState | null;
  approval: Approval | null;
  decisions: Array<{ kind: string; approved: boolean; at: string; actor: string }>;
  diagnostics: string[];
  signInUrl: string | null;
  error: string | null;
}
