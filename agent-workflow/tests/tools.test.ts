import { describe, expect, it } from "vitest";
import { planChecks } from "../src/tools/checks.js";
import { DevServerError, waitForUrl } from "../src/tools/devServer.js";
import { prTitle, renderPrBody } from "../src/nodes/prBody.js";
import type { WorkflowStateType } from "../src/state.js";
import path from "node:path";

describe("planChecks", () => {
  const checks = [
    { name: "jest-api", whenChanged: "^api/", command: "run {files}" },
    { name: "jest-web", whenChanged: "^web/", command: "run {files}" },
    { name: "always", command: "echo ok" },
  ];

  it("runs only checks whose pattern matches, expanding {files} to absolute paths", () => {
    const planned = planChecks(checks, ["api/a.ts", "api/b.ts"], path.resolve("/repo"));
    expect(planned.map((check) => check.name)).toEqual(["jest-api", "always"]);
    expect(planned[0].command).toContain(`"${path.resolve("/repo", "api/a.ts")}"`);
    expect(planned[0].command).toContain(`"${path.resolve("/repo", "api/b.ts")}"`);
  });

  it("keeps an unconditional check even when nothing changed", () => {
    expect(planChecks(checks, [], "/repo").map((check) => check.name)).toEqual(["always"]);
  });
});

describe("waitForUrl", () => {
  it("resolves once the server answers", async () => {
    let calls = 0;
    await waitForUrl("http://x", 5, async () => ++calls >= 2);
    expect(calls).toBe(2);
  });

  it("throws a DevServerError when the server never answers", async () => {
    await expect(waitForUrl("http://x", 1, async () => false)).rejects.toBeInstanceOf(DevServerError);
  });
});

describe("PR text", () => {
  const plan = (repo: string) => ({ repo, summary: `change ${repo}`, plannedFiles: [], testPlan: [] });
  const repoState = { repoPath: "/w", branch: "b", changedFiles: ["a.ts"], checkResults: [{ name: "jest", passed: true, output: "" }], diff: "", commitSha: "", prUrl: "" };
  const state = (patch: Partial<WorkflowStateType> = {}, plans = [plan("api")]) =>
    ({
      ticketKey: "IB-7",
      spec: { summary: "Fix rounding. More text here.", acceptanceCriteria: ["rounds half up"], repoPlans: plans, contract: "" },
      repos: { api: repoState, web: { ...repoState, checkResults: [{ name: "vitest", passed: true, output: "" }] } },
      findings: [],
      round: 1,
      maxRounds: 3,
      risk: { tier: "medium", reasons: ["state"] },
      e2e: null,
      ...patch,
    }) as unknown as WorkflowStateType;
  const severities = () => ["high", "medium"] as Array<"high" | "medium" | "low">;

  it("titles with the ticket key and the first sentence, and omits the key when there is none", () => {
    expect(prTitle(state())).toBe("IB-7: Fix rounding.");
    expect(prTitle(state({ ticketKey: "" }))).toBe("Fix rounding.");
  });

  it("adds the repo name to the title only when the change spans several repos", () => {
    expect(prTitle(state(), "api")).toBe("IB-7: Fix rounding.");
    expect(prTitle(state({}, [plan("api"), plan("web")]), "web")).toBe("IB-7: Fix rounding. [web]");
  });

  it("cuts a long headline at a word boundary and marks it, never mid-word or on punctuation", () => {
    const long = `${"word ".repeat(19)}tail, and more words after the cut point`;
    const title = prTitle(state({ ticketKey: "", spec: { summary: long, repoPlans: [plan("api")] } as never }));
    expect(title.length).toBeLessThanOrEqual(100);
    expect(title.endsWith("…")).toBe(true);
    expect(title.slice(0, -1)).not.toMatch(/[\s,;:(-]$/);
    expect(title.slice(0, -1).split(" ").every((token) => token === "word" || token === "tail")).toBe(true);
  });

  it("states what was checked, what is still open and that a human must review", () => {
    const findings = [
      { repo: "api", reviewer: "quality", severity: "high", title: "Open bug", detail: "d", round: 1 },
      { repo: "api", reviewer: "security", severity: "low", title: "Harden header", detail: "d", round: 1 },
    ] as WorkflowStateType["findings"];
    const body = renderPrBody(state({ findings }), "api", severities);
    expect(body).toContain("Ticket: IB-7");
    expect(body).toContain("- jest");
    expect(body).toContain("Fix attempts used: 1/3");
    expect(body).toContain("Blocking findings still open: 1");
    expect(body).toContain("[low] (security) Harden header");
    expect(body).toContain("A human must review before merge");
  });

  it("scopes checks and findings to the repo, and links the related PRs and the contract", () => {
    const findings = [{ repo: "web", reviewer: "quality", severity: "high", title: "Web only", detail: "d", round: 1 }] as WorkflowStateType["findings"];
    const multi = state({ findings, spec: { summary: "Add field.", acceptanceCriteria: [], repoPlans: [plan("api"), plan("web")], contract: "GET /grades returns roundedScore:number" } as never });
    const apiBody = renderPrBody(multi, "api", severities, [{ repo: "web", url: "https://github.com/acme/web/pull/9" }]);
    expect(apiBody).toContain("This repository (api): change api");
    expect(apiBody).toContain("web: https://github.com/acme/web/pull/9");
    expect(apiBody).toContain("GET /grades returns roundedScore:number");
    expect(apiBody).toContain("Blocking findings still open: 0");
    expect(apiBody).not.toContain("Web only");
    expect(renderPrBody(multi, "web", severities)).toContain("Blocking findings still open: 1");
  });
});
