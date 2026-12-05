import { Command } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import { buildGraph } from "../src/graph.js";
import { E2E_CONFIG, fakePorts, interrupts, run, startState } from "./helpers/fakePorts.js";

describe("workflow: happy path and gates", () => {
  it("takes a low-risk change through review, commit and a draft PR", async () => {
    const { ports, calls } = fakePorts();
    const result = await run(ports, "happy");
    expect(result.status).toBe("published");
    expect(result.repos.t.prUrl).toBe("https://github.com/acme/t/pull/7");
    expect(calls.branches).toEqual(["agent/IB-123-fix-grade-rounding"]);
    expect(calls.commits).toEqual(["IB-123: Fix grade rounding."]);
    expect(calls.published[0].title).toBe("IB-123: Fix grade rounding.");
    expect(calls.published[0].body).toContain("human must review");
  });

  it("takes the diff once per round, before the parallel reviewers start", async () => {
    const { ports, calls } = fakePorts({ changedFiles: ["src/ui/Grade.tsx"] });
    await run(ports, "diff-once");
    expect(calls.reviews).toHaveLength(3);
    expect(calls.diffs).toBe(1);
  });

  it("skips the frontend reviewer when no UI file changed", async () => {
    const { ports, calls } = fakePorts({ changedFiles: ["src/service/rounding.ts"] });
    await run(ports, "no-ui");
    expect(calls.reviews.sort()).toEqual(["quality", "security"]);
  });

  it("runs the frontend reviewer when a UI file changed", async () => {
    const { ports, calls } = fakePorts({ changedFiles: ["src/ui/Grade.tsx"] });
    await run(ports, "ui");
    expect(calls.reviews.sort()).toEqual(["frontend", "quality", "security"]);
  });

  it("pauses a high-risk spec for approval and touches nothing until approved", async () => {
    const { ports, calls } = fakePorts({ plannedFiles: ["src/auth/session.ts"] });
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "high-approve" } };

    const paused = await graph.invoke(startState(), config);
    expect(interrupts(paused).map((item) => item.value.kind)).toEqual(["authorize"]);
    expect(calls.branches).toHaveLength(0);
    expect(calls.coder).toHaveLength(0);

    const resumed = await graph.invoke(new Command({ resume: true }), config);
    expect(resumed.status).toBe("published");
  });

  it("ends without preparing a workspace when a human rejects a high-risk spec", async () => {
    const { ports, calls } = fakePorts({ plannedFiles: ["src/auth/session.ts"] });
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "high-reject" } };

    await graph.invoke(startState(), config);
    const result = await graph.invoke(new Command({ resume: false }), config);
    expect(result.status).toBe("rejected");
    expect(calls.branches).toHaveLength(0);
    expect(calls.commits).toHaveLength(0);
  });
});

describe("workflow: publishing", () => {
  it("commits locally but never publishes when publishing is disabled", async () => {
    const { ports, calls } = fakePorts();
    const result = await run(ports, "no-publish", { publish: "no" });
    expect(result.status).toBe("ready_for_review");
    expect(calls.commits).toHaveLength(1);
    expect(calls.published).toHaveLength(0);
  });

  it("asks before pushing and publishes only after approval", async () => {
    const { ports, calls } = fakePorts();
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "ask-yes" } };

    const paused = await graph.invoke(startState({ publish: "ask" }), config);
    expect(interrupts(paused).map((item) => item.value.kind)).toEqual(["publish_approval"]);
    expect(calls.published).toHaveLength(0);

    const result = await graph.invoke(new Command({ resume: true }), config);
    expect(result.status).toBe("published");
  });

  it("keeps the work local when the human declines to publish", async () => {
    const { ports, calls } = fakePorts();
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "ask-no" } };

    await graph.invoke(startState({ publish: "ask" }), config);
    const result = await graph.invoke(new Command({ resume: false }), config);
    expect(result.status).toBe("ready_for_review");
    expect(calls.published).toHaveLength(0);
  });
});

describe("workflow: browser stage routing", () => {
  const withE2e = { e2e: E2E_CONFIG };

  it("runs the browser stage for a spec that asks for it", async () => {
    const { ports, calls } = fakePorts({ needsE2E: true, overlay: withE2e });
    const result = await run(ports, "e2e-on");
    expect(calls.e2e).toBe(1);
    expect(calls.published[0].body).toContain("all scenarios passed");
    expect(result.status).toBe("published");
  });

  it("skips the browser stage when disabled by flag or when the repo has no e2e config", async () => {
    const flagged = fakePorts({ needsE2E: true, overlay: withE2e });
    await run(flagged.ports, "e2e-flag", { skipE2e: true });
    const unconfigured = fakePorts({ needsE2E: true });
    await run(unconfigured.ports, "e2e-none");
    expect(flagged.calls.e2e + unconfigured.calls.e2e).toBe(0);
  });

  it("fills in a summary from the scenario counts when the browser agent returns none", async () => {
    const { ports } = fakePorts({ needsE2E: true, overlay: withE2e, e2eSummary: "  " });
    const result = await run(ports, "e2e-empty-summary");
    expect(result.e2e?.summary).toBe("1/1 scenario(s) passed");
    expect(result.log.join("\n")).toContain("e2e: passed (1 scenario(s)): 1/1 scenario(s) passed");
  });

  it("does not block when the app could not start and says so in the PR", async () => {
    const { ports, calls } = fakePorts({ needsE2E: true, overlay: withE2e, e2eOutcomes: ["not-run"] });
    const result = await run(ports, "e2e-not-run");
    expect(result.status).toBe("published");
    expect(calls.published[0].body).toContain("not run: dev server did not start");
  });
});
