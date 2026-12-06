import { describe, expect, it } from "vitest";
import { runGraphSession } from "../src/dashboard/session.js";
import type { DashboardEvent } from "../src/dashboard/session.js";
import { fakePorts, startState } from "./helpers/fakePorts.js";

describe("dashboard graph session", () => {
  it("does not code before implementation approval and does not publish before a separate decision", async () => {
    const { ports, calls } = fakePorts();
    const events: DashboardEvent[] = [];
    const ids: string[] = [];
    const result = await runGraphSession(ports, startState({ authorize: "ask", publish: "ask" }), "dashboard-gates", (event) => events.push(event), async (approval) => {
      ids.push(approval.id);
      if (approval.kind === "authorize") {
        expect(calls.coder).toHaveLength(0);
        expect(calls.branches).toHaveLength(0);
        return true;
      }
      expect(calls.coder).toHaveLength(1);
      expect(calls.commits).toHaveLength(1);
      expect(calls.published).toHaveLength(0);
      return false;
    });
    expect(result.status).toBe("ready_for_review");
    expect(calls.published).toHaveLength(0);
    expect(new Set(ids).size).toBe(2);
    expect(events.some((event) => event.type === "stage" && event.stage === "code")).toBe(true);
    expect(events.filter((event) => event.type === "approval")).toHaveLength(2);
  });

  it("stops without preparing a worktree when the dashboard rejects implementation", async () => {
    const { ports, calls } = fakePorts();
    const result = await runGraphSession(ports, startState({ authorize: "ask", publish: "ask" }), "dashboard-reject", () => undefined, async () => false);
    expect(result.status).toBe("rejected");
    expect(calls.prepared).toHaveLength(0);
    expect(calls.coder).toHaveLength(0);
  });

  it("opens draft PRs only when both decisions are approved", async () => {
    const { ports, calls } = fakePorts();
    const result = await runGraphSession(ports, startState({ authorize: "ask", publish: "ask" }), "dashboard-publish", () => undefined, async () => true);
    expect(result.status).toBe("published");
    expect(calls.published).toHaveLength(1);
  });
});
