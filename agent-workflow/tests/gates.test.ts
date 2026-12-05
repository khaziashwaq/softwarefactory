import { describe, expect, it } from "vitest";
import { buildTarget } from "../src/config.js";
import { assessRisk } from "../src/gates/risk.js";
import { checksPassed, openFindings, routeAfterChecks, routeAfterE2e, routeAfterTriage, severitiesOf, wantsE2e } from "../src/gates/routing.js";
import type { Finding, RepoState, Spec, WorkflowStateType } from "../src/state.js";

const target = buildTarget("t", "/repo", {
  highRisk: [{ pattern: "^packages/common/", reason: "shared common code" }],
  mediumRisk: [{ pattern: "/sagas?/", reason: "state transitions" }],
});

describe("assessRisk", () => {
  it("is high when any file matches a high-risk rule, even if others are medium", () => {
    const result = assessRisk(["packages/author/src/features/x/saga/a.ts", "packages/common/util/b.ts"], target);
    expect(result).toEqual({ tier: "high", reasons: ["shared common code"] });
  });

  it("is medium when only medium rules match, and low when nothing matches", () => {
    expect(assessRisk(["packages/author/src/features/x/saga/a.ts"], target).tier).toBe("medium");
    expect(assessRisk(["packages/grading/src/components/Button.tsx"], target).tier).toBe("low");
  });

  it("normalizes Windows separators before matching", () => {
    expect(assessRisk(["packages\\common\\util\\b.ts"], target).tier).toBe("high");
  });
});

const repoState = (passed: boolean[], changedFiles: string[] = []): RepoState => ({
  repoPath: "/w",
  branch: "b",
  changedFiles,
  checkResults: passed.map((ok, index) => ({ name: `c${index}`, passed: ok, output: "" })),
  diff: "",
  commitSha: "",
  prUrl: "",
});
const finding = (severity: Finding["severity"], round: number, repo = "api"): Finding => ({ repo, reviewer: "quality", severity, title: "t", detail: "d", round });
const blocking = severitiesOf([{ name: "api", fixSeverities: ["high", "medium"] }, { name: "web", fixSeverities: ["high"] }]);

describe("checks across repos", () => {
  it("passes only when every repo's checks pass", () => {
    expect(checksPassed({ api: repoState([true]), web: repoState([true, true]) })).toBe(true);
    expect(checksPassed({ api: repoState([true]), web: repoState([true, false]) })).toBe(false);
  });

  it("moves on to review when checks pass, retries while rounds remain, then hands over", () => {
    const green = { api: repoState([true]) };
    const red = { api: repoState([true]), web: repoState([false]) };
    expect(routeAfterChecks({ repos: green, round: 3, maxRounds: 3 })).toBe("review");
    expect(routeAfterChecks({ repos: red, round: 2, maxRounds: 3 })).toBe("code");
    expect(routeAfterChecks({ repos: red, round: 3, maxRounds: 3 })).toBe("handoff");
  });
});

describe("openFindings", () => {
  it("counts only current-round findings at the threshold of the repo they belong to", () => {
    const findings = [finding("high", 0), finding("high", 1), finding("low", 1), finding("medium", 1, "api"), finding("medium", 1, "web")];
    // web only blocks on high, so its medium finding stays a note
    expect(openFindings(findings, 1, blocking)).toHaveLength(2);
  });
});

const spec = (needsE2E: boolean): Spec => ({ summary: "s", workspaces: [], acceptanceCriteria: [], testPlan: [], needsE2E, e2eScenarios: [], repoPlans: [], contract: "" });
const e2e = { startCommand: "x", url: "http://localhost:1", readyTimeoutSec: 5, entry: true };
const web = { name: "web", e2e, uiPattern: "\\.tsx$", fixSeverities: ["high" as const, "medium" as const] };
const api = { name: "api", e2e: undefined, uiPattern: "\\.tsx$", fixSeverities: ["high" as const, "medium" as const] };

describe("wantsE2e", () => {
  const options = { skipE2e: false, publish: "yes" as const, atlassian: true, authorize: "yes" as const, skipReadiness: false };

  it("needs at least one repo with an e2e config and honours --skip-e2e", () => {
    expect(wantsE2e(spec(true), options, {}, [api])).toBe(false);
    expect(wantsE2e(spec(true), { ...options, skipE2e: true }, {}, [web])).toBe(false);
  });

  it("runs when the spec asks for it or when a UI file changed in any repo", () => {
    expect(wantsE2e(spec(true), options, {}, [web])).toBe(true);
    expect(wantsE2e(spec(false), options, { web: repoState([], ["src/Grade.tsx"]) }, [api, web])).toBe(true);
    expect(wantsE2e(spec(false), options, { web: repoState([], ["src/grade.ts"]) }, [api, web])).toBe(false);
  });
});

describe("routeAfterTriage and routeAfterE2e", () => {
  const base = { spec: spec(false), options: { skipE2e: false, publish: "yes", atlassian: true, authorize: "yes", skipReadiness: false }, repos: { api: repoState([true]) }, round: 0, maxRounds: 3, findings: [] } as unknown as WorkflowStateType;

  it("sends blocking findings back to code while rounds remain, otherwise hands over", () => {
    const blocked = { ...base, findings: [finding("high", 0)] } as WorkflowStateType;
    expect(routeAfterTriage(blocked, [api, web])).toBe("code");
    expect(routeAfterTriage({ ...blocked, round: 3, findings: [finding("high", 3)] }, [api, web])).toBe("handoff");
  });

  it("goes to the browser stage when wanted, and straight to commit otherwise", () => {
    expect(routeAfterTriage({ ...base, spec: spec(true) }, [api, web])).toBe("e2e");
    expect(routeAfterTriage(base, [api, web])).toBe("commit");
  });

  it("treats a failed browser run like any other failure", () => {
    const failed = { name: "n", passed: false, notes: "" };
    const report = { ran: true, passed: false, summary: "", scenarios: [failed], screenshots: [], suspectedRepos: [] };
    expect(routeAfterE2e({ e2e: report, round: 1, maxRounds: 3 })).toBe("code");
    expect(routeAfterE2e({ e2e: report, round: 3, maxRounds: 3 })).toBe("handoff");
    expect(routeAfterE2e({ e2e: null, round: 3, maxRounds: 3 })).toBe("commit");
  });
});
