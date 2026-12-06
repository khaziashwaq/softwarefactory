import type { TargetConfig } from "../config.js";
import type { AgentRequest, AssessRequest, ContextRequest, ContextResult, E2eRequest, ReviewRequest } from "../ports.js";
import type { E2eReport, Finding, Spec, TicketAssessment } from "../state.js";

export interface WorkflowRunner {
  gatherContext(request: ContextRequest): Promise<ContextResult>;
  assessTicket(request: AssessRequest, repos: TargetConfig[]): Promise<TicketAssessment>;
  proposeSpec(ticket: string, guidance: string, repos: TargetConfig[]): Promise<Spec>;
  runCoder(request: AgentRequest): Promise<void>;
  review(request: ReviewRequest): Promise<Finding[]>;
  runE2e(request: E2eRequest, artifactsDir: string): Promise<E2eReport>;
  close(): Promise<void>;
}

export interface RunnerOptions {
  model?: string;
  atlassianUrl?: string;
  rememberAtlassian?: boolean;
  onSignIn?: (url: string) => void;
}

export type Provider = "copilot" | "claude";

export async function createRunner(provider: Provider, promptsDir: string, options: RunnerOptions = {}): Promise<WorkflowRunner> {
  if (provider === "claude") {
    const { createClaudeRunner } = await import("./claude.js");
    return createClaudeRunner(promptsDir, options);
  }
  const { createCopilotRunner } = await import("./copilot.js");
  return createCopilotRunner(promptsDir, options);
}
