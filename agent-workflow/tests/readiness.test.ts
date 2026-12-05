import { Command } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import { buildReadiness } from "../src/gates/readiness.js";
import { buildGraph, buildReadinessGraph } from "../src/graph.js";
import { buildLedger } from "../src/ledger.js";
import type { TicketAssessment } from "../src/state.js";
import { fakePorts, interrupts, run, startState } from "./helpers/fakePorts.js";

const assessment = (patch: Partial<TicketAssessment> = {}): TicketAssessment => ({
  verdict: "ready",
  hasAcceptanceCriteria: true,
  scope: "small",
  blockingQuestions: [],
  warnings: [],
  summary: "Clear ticket.",
  ...patch,
});

describe("buildReadiness", () => {
  it("is ready when nothing is wrong", () => {
    const report = buildReadiness([{ repo: "api", blockers: [], warnings: [] }], assessment());
    expect(report).toMatchObject({ verdict: "ready", blockers: [], warnings: [] });
  });

  it("turns a ticket that needs clarification into blockers carrying the questions", () => {
    const report = buildReadiness([], assessment({ verdict: "needs_clarification", blockingQuestions: ["Round half up or to even?"] }));
    expect(report.verdict).toBe("blocked");
    expect(report.blockers).toEqual(["Ticket needs clarification: Round half up or to even?"]);
  });

  it("still blocks, with a generic message, when clarification is needed but no question was given", () => {
    expect(buildReadiness([], assessment({ verdict: "needs_clarification" })).blockers[0]).toContain("no specific question");
  });

  it("blocks on an environment blocker and labels it with its repo only when several repos are involved", () => {
    const one = buildReadiness([{ repo: "api", blockers: ["Base branch missing"], warnings: [] }], assessment());
    const two = buildReadiness([{ repo: "api", blockers: ["Base branch missing"], warnings: [] }, { repo: "web", blockers: [], warnings: ["No checks"] }], assessment());
    expect(one.blockers).toEqual(["Base branch missing"]);
    expect(two.blockers).toEqual(["api: Base branch missing"]);
    expect(two.warnings).toEqual(["web: No checks"]);
  });

  it("warns, without blocking, about missing acceptance criteria and a large or unclear scope", () => {
    const report = buildReadiness([], assessment({ hasAcceptanceCriteria: false, scope: "large", warnings: ["Touches shared code"] }));
    expect(report.verdict).toBe("warnings");
    expect(report.warnings).toEqual([
      "The ticket has no explicit acceptance criteria; the spec will have to derive them",
      "The scope looks large; consider splitting the ticket",
      "Touches shared code",
    ]);
    expect(buildReadiness([], assessment({ scope: "unclear" })).warnings[0]).toContain("unclear");
  });
});

describe("workflow: readiness check", () => {
  it("stops before any planning when the ticket needs clarification", async () => {
    const { ports, calls } = fakePorts({ assessment: assessment({ verdict: "needs_clarification", blockingQuestions: ["Which scale: 0-100 or 0-10?"] }) });
    const result = await run(ports, "rd-clarify");
    expect(result.status).toBe("needs_human");
    expect(result.log.join("\n")).toContain("Which scale: 0-100 or 0-10?");
    expect(calls.specInputs).toHaveLength(0);
    expect(calls.prepared).toHaveLength(0);
  });

  it("stops when a repo cannot be reached, naming the repo", async () => {
    const { ports, calls } = fakePorts({
      repos: [{ name: "api" }, { name: "web" }],
      repoReadiness: { web: { blockers: ['Base branch "main" cannot be found'] } },
    });
    const result = await run(ports, "rd-repo-blocked");
    expect(result.status).toBe("needs_human");
    expect(result.log.join("\n")).toContain('web: Base branch "main" cannot be found');
    expect(calls.repoChecks).toEqual(["api", "web"]);
    expect(calls.specInputs).toHaveLength(0);
  });

  it("carries warnings on to the engineer instead of stopping", async () => {
    const { ports } = fakePorts({ assessment: assessment({ hasAcceptanceCriteria: false }), repoReadiness: { t: { warnings: ["No automated checks detected"] } } });
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "rd-warnings" } };
    const paused = await graph.invoke(startState({ authorize: "ask" }), config);
    const [request] = interrupts(paused) as Array<{ value: { kind: string; readiness: { verdict: string; warnings: string[] } } }>;
    expect(request.value.readiness.verdict).toBe("warnings");
    expect(request.value.readiness.warnings).toEqual(["No automated checks detected", "The ticket has no explicit acceptance criteria; the spec will have to derive them"]);
  });

  it("assesses the ticket together with its linked documents", async () => {
    const SPEC_URL = "https://acme.atlassian.net/wiki/spaces/G/pages/42/Spec";
    const { ports, calls } = fakePorts({
      context: () => ({ documents: [{ requestedUrl: SPEC_URL, url: SPEC_URL, title: "Spec", kind: "confluence", content: "Round half away from zero." }], unreadable: [] }),
    });
    await run(ports, "rd-context", { ticket: `IB-9 rounding ${SPEC_URL}` });
    expect(calls.assessments[0].ticket).toContain("Round half away from zero.");
  });

  it("can be skipped on request", async () => {
    const { ports, calls } = fakePorts({ assessment: assessment({ verdict: "needs_clarification", blockingQuestions: ["?"] }) });
    const result = await run(ports, "rd-skip", { skipReadiness: true });
    expect(result.status).toBe("published");
    expect(calls.assessments).toHaveLength(0);
    expect(calls.repoChecks).toHaveLength(0);
  });

  it("runs on its own without planning or touching a repo", async () => {
    const { ports, calls } = fakePorts({ assessment: assessment({ hasAcceptanceCriteria: false }) });
    const result = await buildReadinessGraph(ports).invoke(startState());
    expect(result.readiness?.verdict).toBe("warnings");
    expect(calls.specInputs).toHaveLength(0);
    expect(calls.prepared).toHaveLength(0);

    const blocked = fakePorts({ assessment: assessment({ verdict: "needs_clarification", blockingQuestions: ["?"] }) });
    expect((await buildReadinessGraph(blocked.ports).invoke(startState())).status).toBe("needs_human");
  });
});

describe("workflow: authorize gate", () => {
  it("asks for an explicit yes on every ticket by default, even a low-risk one", async () => {
    const { ports, calls } = fakePorts();
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "rd-ask" } };
    const paused = await graph.invoke(startState({ authorize: "ask" }), config);
    const [request] = interrupts(paused) as Array<{ value: { kind: string; tier: string; spec: { summary: string } } }>;
    expect(request.value).toMatchObject({ kind: "authorize", tier: "low" });
    expect(request.value.spec.summary).toContain("Fix grade rounding");
    expect(calls.prepared).toHaveLength(0);
    expect(calls.coder).toHaveLength(0);
  });

  it("proceeds once a human authorizes, and records who", async () => {
    const { ports, calls } = fakePorts();
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "rd-approve" } };
    await graph.invoke(startState({ authorize: "ask" }), config);
    const result = await graph.invoke(new Command({ resume: true }), config);
    expect(result.status).toBe("published");
    expect(result.authorizedBy).toBe("human");
    expect(calls.published[0].body).toContain("Authorized by: human");
  });

  it("ends without preparing anything when the engineer declines", async () => {
    const { ports, calls } = fakePorts();
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "rd-decline" } };
    await graph.invoke(startState({ authorize: "ask" }), config);
    const result = await graph.invoke(new Command({ resume: false }), config);
    expect(result.status).toBe("rejected");
    expect(result.authorizedBy).toBe("");
    expect(calls.prepared).toHaveLength(0);
    expect(calls.commits).toHaveLength(0);
  });

  it("pre-approves a low-risk plan with --authorize and says so", async () => {
    const { ports } = fakePorts();
    const result = await run(ports, "rd-flag", { authorize: "yes" });
    expect(result.authorizedBy).toBe("flag");
    expect(result.log.join("\n")).toContain("pre-approved by --authorize");
  });

  it("still asks a human about a high-risk plan even with --authorize", async () => {
    const { ports, calls } = fakePorts({ plannedFiles: ["src/auth/session.ts"] });
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "rd-high-flag" } };
    const paused = await graph.invoke(startState({ authorize: "yes" }), config);
    const [request] = interrupts(paused) as Array<{ value: { kind: string; tier: string } }>;
    expect(request.value).toMatchObject({ kind: "authorize", tier: "high" });
    expect(calls.prepared).toHaveLength(0);
  });

  it("shows the readiness warnings and the authorization in the PR and the ledger", async () => {
    const { ports, calls } = fakePorts({ assessment: assessment({ hasAcceptanceCriteria: false }) });
    const result = await run(ports, "rd-evidence");
    expect(calls.published[0].body).toContain("## Readiness and authorization");
    expect(calls.published[0].body).toContain("Readiness check: warnings (scope small, acceptance criteria missing)");
    expect(calls.published[0].body).toContain("The ticket has no explicit acceptance criteria");
    const ledger = buildLedger(result, { runId: "r", repos: ["t"], startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:10Z" });
    expect(ledger.authorizedBy).toBe("flag");
    expect(ledger.readiness?.verdict).toBe("warnings");
  });
});
