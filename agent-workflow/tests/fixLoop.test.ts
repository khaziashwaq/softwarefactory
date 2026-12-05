import { describe, expect, it } from "vitest";
import { E2E_CONFIG, fakePorts, run } from "./helpers/fakePorts.js";

const high = (title: string) => [{ severity: "high" as const, title }];

describe("fix loop: one shared round budget", () => {
  it("feeds failing check output back to the coder and recovers", async () => {
    const { ports, calls } = fakePorts({ checkOutcomes: [false, true] });
    const result = await run(ports, "checks-recover");
    expect(result.status).toBe("published");
    expect(result.round).toBe(1);
    expect(calls.coder[1]).toContain("expected 2 received 1");
  });

  it("sends blocking review findings back to the coder, then re-reviews", async () => {
    const { ports, calls } = fakePorts({ findingsFor: (role, round) => (role === "security" && round === 0 ? high("Missing permission check") : []) });
    const result = await run(ports, "review-fix");
    expect(result.status).toBe("published");
    expect(result.round).toBe(1);
    expect(calls.coder[1]).toContain("Missing permission check");
    expect(calls.reviews.filter((role) => role === "security")).toHaveLength(2);
  });

  it("does not spend a round on low-severity notes but lists them in the PR", async () => {
    const { ports, calls } = fakePorts({ findingsFor: (role) => (role === "quality" ? [{ severity: "low", title: "Rename helper" }] : []) });
    const result = await run(ports, "low-note");
    expect(result.round).toBe(0);
    expect(calls.coder).toHaveLength(1);
    expect(calls.published[0].body).toContain("Rename helper");
  });

  it("sends a failed browser scenario back to the coder and re-verifies", async () => {
    const { ports, calls } = fakePorts({ needsE2E: true, overlay: { e2e: E2E_CONFIG }, e2eOutcomes: [false, true] });
    const result = await run(ports, "e2e-fix");
    expect(result.status).toBe("published");
    expect(calls.e2e).toBe(2);
    expect(calls.coder[1]).toContain("page showed 2 instead of 3");
  });

  it("stops after maxRounds fix attempts when checks never pass, without committing", async () => {
    const { ports, calls } = fakePorts({ checkOutcomes: [false] });
    const result = await run(ports, "cap-checks", { maxRounds: 3 });
    expect(result.status).toBe("needs_human");
    expect(calls.coder).toHaveLength(4);
    expect(calls.commits).toHaveLength(0);
    expect(calls.reviews).toHaveLength(0);
  });

  it("applies the same cap when reviewers keep finding blocking issues", async () => {
    const { ports, calls } = fakePorts({ findingsFor: () => high("Still broken") });
    const result = await run(ports, "cap-review", { maxRounds: 2 });
    expect(result.status).toBe("needs_human");
    expect(calls.coder).toHaveLength(3);
    expect(calls.commits).toHaveLength(0);
    expect(calls.published).toHaveLength(0);
  });

  it("shares the budget across stages instead of resetting it per stage", async () => {
    // Round 0 fails checks, round 1 passes checks but reviewers object, round 2 fails the browser.
    const { ports, calls } = fakePorts({
      needsE2E: true,
      overlay: { e2e: E2E_CONFIG },
      checkOutcomes: [false, true],
      findingsFor: (role, round) => (role === "quality" && round === 1 ? high("Edge case missed") : []),
      e2eOutcomes: [false],
    });
    const result = await run(ports, "cap-shared", { maxRounds: 2 });
    expect(result.status).toBe("needs_human");
    expect(result.round).toBe(2);
    expect(calls.coder).toHaveLength(3);
  });

  it("records a timing for every stage that ran", async () => {
    const { ports } = fakePorts();
    const result = await run(ports, "timings");
    const stages = result.timings.map((timing) => timing.stage);
    expect(stages).toEqual(expect.arrayContaining(["intake", "gather_context", "readiness", "write_spec", "authorize", "prepare", "code", "checks", "triage", "commit", "publish", "finish"]));
  });
});
