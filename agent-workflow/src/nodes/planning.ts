import { interrupt } from "@langchain/langgraph";
import type { RiskTier } from "../gates/risk.js";
import { assessRisk } from "../gates/risk.js";
import { targetOf } from "../ports.js";
import type { Ports } from "../ports.js";
import type { ReadinessReport, Spec, WorkflowStateType } from "../state.js";
import { withContext } from "./context.js";
import type { StateUpdate } from "./timed.js";

export const createIntakeNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  const key = state.ticket.match(new RegExp(ports.repos[0].ticketKeyPattern))?.[0] ?? "";
  return {
    ticketKey: key,
    log: [key ? `intake: ticket ${key}` : "intake: no ticket key found; branch and PR title will not carry one"],
  };
};

// The planner is a model, so its repo names are checked against the repos actually in this run.
export function validatePlan(spec: Spec, known: string[]): string[] {
  if (spec.repoPlans.length === 0) return ["the spec plans no repository changes"];
  const unknown = spec.repoPlans.map((plan) => plan.repo).filter((repo) => !known.includes(repo));
  const duplicated = spec.repoPlans.map((plan) => plan.repo).filter((repo, index, all) => all.indexOf(repo) !== index);
  return [
    ...(unknown.length ? [`the spec names repositories that are not part of this run: ${[...new Set(unknown)].join(", ")} (known: ${known.join(", ")})`] : []),
    ...(duplicated.length ? [`the spec lists a repository twice: ${[...new Set(duplicated)].join(", ")}`] : []),
  ];
}

export const createSpecNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  const guidance = await ports.readGuidance();
  const spec = await ports.proposeSpec(withContext(state), guidance);
  const problems = validatePlan(spec, ports.repos.map((repo) => repo.name));
  if (problems.length > 0) return { status: "needs_human", log: [`spec: ${problems.join("; ")}. Stopping instead of guessing.`] };
  const files = spec.repoPlans.map((plan) => `${plan.repo} (${plan.plannedFiles.length})`).join(", ");
  return { spec, log: [`spec: ${spec.repoPlans.length} repo(s): ${files}`] };
};

export const routeAfterSpec = (state: Pick<WorkflowStateType, "status">) => (state.status === "needs_human" ? "end" : "authorize");

// What the engineer sees when deciding whether to queue the ticket: the plan, the risk and the
// readiness findings, so the feasibility call is made on evidence.
export interface AuthorizeRequest {
  kind: "authorize";
  ticketKey: string;
  spec: Spec;
  tier: RiskTier;
  reasons: string[];
  readiness: ReadinessReport | null;
}

const TIER_ORDER: RiskTier[] = ["low", "medium", "high"];

// Every ticket needs an explicit yes before any code is written. --authorize pre-approves low and
// medium risk plans, but a high-risk plan always asks a human. A change is as risky as its riskiest
// repo, judged by that repo's own rules. interrupt() re-runs this node on resume, so nothing may
// happen before it.
export const createAuthorizeNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  if (!state.spec) throw new Error("authorize reached without a spec");
  const assessments = state.spec.repoPlans.map((plan) => ({ plan, risk: assessRisk(plan.plannedFiles, targetOf(ports, plan.repo)) }));
  const tier = assessments.map(({ risk }) => risk.tier).sort((a, b) => TIER_ORDER.indexOf(b) - TIER_ORDER.indexOf(a))[0];
  const multi = assessments.length > 1;
  const reasons = assessments.flatMap(({ plan, risk }) => (risk.tier === tier ? risk.reasons.map((reason) => (multi ? `${plan.repo}: ${reason}` : reason)) : []));
  const risk = { tier, reasons };
  const summary = `${tier} (${reasons.join("; ")})`;

  if (tier !== "high" && state.options.authorize === "yes") {
    return { risk, authorizedBy: "flag", log: [`authorize: risk ${summary}; pre-approved by --authorize`] };
  }
  const request: AuthorizeRequest = { kind: "authorize", ticketKey: state.ticketKey, spec: state.spec, tier, reasons, readiness: state.readiness };
  const approved = interrupt(request) as boolean;
  return approved
    ? { risk, authorizedBy: "human", log: [`authorize: risk ${summary}; approved by human`] }
    : { risk, status: "rejected", log: [`authorize: risk ${summary}; rejected by human`] };
};

export const routeAfterAuthorize = (state: Pick<WorkflowStateType, "status">) => (state.status === "rejected" ? "end" : "prepare");
