import { Command } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import { buildGraph } from "../src/graph.js";
import { buildLedger } from "../src/ledger.js";
import { E2E_CONFIG, fakePorts, interrupts, run, startState } from "./helpers/fakePorts.js";
import type { FakeOptions } from "./helpers/fakePorts.js";

const CONTRACT = "GET /grades returns { roundedScore: number }";

// api is the provider and web the consumer, in the order the planner lists them.
const twoRepos = (extra: FakeOptions = {}, repoPatch: { api?: object; web?: object } = {}) =>
  fakePorts({
    repos: [
      { name: "api", plannedFiles: ["src/api/grades.ts"], ...repoPatch.api },
      { name: "web", plannedFiles: ["src/ui/Grade.tsx"], ...repoPatch.web },
    ],
    contract: CONTRACT,
    ...extra,
  });

const high = (repo: string, title = "Broken") => [{ repo, severity: "high" as const, title }];

describe("cross-repo implementation", () => {
  it("prepares a worktree and branch per repo and implements the provider before the consumer", async () => {
    const { ports, calls } = twoRepos();
    const result = await run(ports, "mr-order");
    expect(calls.prepared.map((entry) => entry.repo)).toEqual(["api", "web"]);
    expect(calls.coderDirs).toEqual(["/work/api", "/work/web"]);
    expect(result.repos.api.branch).toBe("agent/IB-123-fix-grade-rounding");
    expect(result.status).toBe("published");
  });

  it("gives both sides the contract and builds the consumer against the provider's real diff", async () => {
    const { ports, calls } = twoRepos();
    await run(ports, "mr-contract");
    expect(calls.coder[0]).toContain(CONTRACT);
    expect(calls.coder[0]).not.toContain("Already implemented");
    expect(calls.coder[1]).toContain(CONTRACT);
    expect(calls.coder[1]).toContain("Already implemented in api");
    expect(calls.coder[1]).toContain("diff --git a/api-file");
    expect(calls.coder[1]).toContain("You can only edit web");
  });

  it("shows every reviewer all repos' diffs together, so mismatches between repos can be caught", async () => {
    const { ports, calls } = twoRepos();
    await run(ports, "mr-review-all");
    expect(calls.reviews.sort()).toEqual(["frontend", "quality", "security"]);
    for (const repos of calls.reviewRepos) expect(repos).toEqual(["api", "web"]);
  });
});

describe("cross-repo fix loop", () => {
  it("re-codes only the repo whose checks failed, still seeing the provider's diff", async () => {
    const { ports, calls } = twoRepos({}, { web: { checkOutcomes: [false, true] } });
    const result = await run(ports, "mr-checks-one");
    expect(calls.coderDirs).toEqual(["/work/api", "/work/web", "/work/web"]);
    expect(calls.coder[2]).toContain("web: expected 2 received 1");
    expect(calls.coder[2]).toContain("Already implemented in api");
    expect(calls.checksByRepo).toEqual({ api: 2, web: 2 });
    expect(result.round).toBe(1);
    expect(result.status).toBe("published");
  });

  it("routes a review finding to the repo it names", async () => {
    const { ports, calls } = twoRepos({ findingsFor: (role, round) => (role === "quality" && round === 0 ? high("api", "Wrong rounding") : []) });
    await run(ports, "mr-finding-api");
    expect(calls.coderDirs).toEqual(["/work/api", "/work/web", "/work/api"]);
    expect(calls.coder[2]).toContain("Wrong rounding");
  });

  it("sends a finding that names an unknown repo to the primary repo instead of dropping it", async () => {
    const { ports, calls } = twoRepos({ findingsFor: (role, round) => (role === "security" && round === 0 ? high("ghost", "Lost finding") : []) });
    await run(ports, "mr-finding-unknown");
    expect(calls.coderDirs[2]).toBe("/work/api");
    expect(calls.coder[2]).toContain("Lost finding");
  });

  it("applies each repo's own blocking threshold", async () => {
    const medium = (repo: string) => [{ repo, severity: "medium" as const, title: `Medium in ${repo}` }];
    const lenient = twoRepos({ findingsFor: (role, round) => (role === "quality" && round === 0 ? medium("web") : []) }, { web: { overlay: { fixSeverities: ["high"] } } });
    const lenientResult = await run(lenient.ports, "mr-threshold-web");
    expect(lenientResult.round).toBe(0);
    expect(lenient.calls.coder).toHaveLength(2);

    const strict = twoRepos({ findingsFor: (role, round) => (role === "quality" && round === 0 ? medium("api") : []) }, { web: { overlay: { fixSeverities: ["high"] } } });
    expect((await run(strict.ports, "mr-threshold-api")).round).toBe(1);
  });

  it("sends a browser failure only to the repos suspected, or to all repos when unsure", async () => {
    const overlay = { e2e: E2E_CONFIG };
    const targeted = twoRepos({ needsE2E: true, e2eOutcomes: [false, true], suspectedRepos: ["api"] }, { web: { overlay } });
    await run(targeted.ports, "mr-e2e-api");
    expect(targeted.calls.coderDirs).toEqual(["/work/api", "/work/web", "/work/api"]);

    const unsure = twoRepos({ needsE2E: true, e2eOutcomes: [false, true] }, { web: { overlay } });
    await run(unsure.ports, "mr-e2e-unsure");
    expect(unsure.calls.coderDirs).toEqual(["/work/api", "/work/web", "/work/api", "/work/web"]);
  });

  it("spends one shared budget across repos and stages, then hands over with every work copy listed", async () => {
    const { ports, calls } = twoRepos({}, { web: { checkOutcomes: [false] } });
    const result = await run(ports, "mr-cap", { maxRounds: 2 });
    expect(result.status).toBe("needs_human");
    // initial pass codes both repos; each of the two fix attempts re-codes only the failing web repo
    expect(calls.coderDirs).toEqual(["/work/api", "/work/web", "/work/web", "/work/web"]);
    expect(calls.commits).toHaveLength(0);
    expect(result.log.join("\n")).toContain("api: /work/api");
    expect(result.log.join("\n")).toContain("web: /work/web");
  });
});

describe("cross-repo gates and browser run", () => {
  it("asks for approval when any repo's plan is high-risk, naming the repo", async () => {
    const { ports, calls } = twoRepos({}, { web: { plannedFiles: ["src/auth/login.tsx"] } });
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "mr-high" } };
    const paused = await graph.invoke(startState(), config);
    const [request] = interrupts(paused) as Array<{ value: { kind: string; reasons: string[] } }>;
    expect(request.value.kind).toBe("authorize");
    expect(request.value.reasons).toEqual(["web: authentication code"]);
    expect(calls.prepared).toHaveLength(0);
    expect((await graph.invoke(new Command({ resume: true }), config)).status).toBe("published");
  });

  it("starts every repo's service for the browser run and tells the agent which one is the entry", async () => {
    const { ports, calls } = twoRepos(
      { needsE2E: true },
      { api: { overlay: { e2e: { startCommand: "serve-api", url: "http://localhost:8080/health", readyTimeoutSec: 5, entry: false } } }, web: { overlay: { e2e: E2E_CONFIG } } },
    );
    await run(ports, "mr-e2e-services");
    expect(calls.e2eRequests[0].services).toEqual([
      { repo: "api", url: "http://localhost:8080/health", entry: false },
      { repo: "web", url: "http://localhost:3000", entry: true },
    ]);
    expect(calls.e2eRequests[0].repoPaths).toEqual({ api: "/work/api", web: "/work/web" });
  });
});

describe("cross-repo plan validation", () => {
  it.each([
    ["a repo that is not part of the run", (repo: string) => repo.replace("web", "ghost"), "ghost"],
    ["the same repo listed twice", (repo: string) => repo.replace("web", "api"), "twice"],
  ])("stops before touching anything when the plan has %s", async (_label, rename, message) => {
    const { ports, calls } = twoRepos({
      planOverride: (spec) => ({ ...spec, repoPlans: spec.repoPlans.map((plan) => ({ ...plan, repo: rename(plan.repo) })) }),
    });
    const result = await run(ports, `mr-bad-plan-${message}`);
    expect(result.status).toBe("needs_human");
    expect(result.log.join("\n")).toContain(message);
    expect(calls.prepared).toHaveLength(0);
  });

  it("stops when the plan changes no repository", async () => {
    const { ports, calls } = twoRepos({ planOverride: (spec) => ({ ...spec, repoPlans: [] }) });
    expect((await run(ports, "mr-empty-plan")).status).toBe("needs_human");
    expect(calls.prepared).toHaveLength(0);
  });
});

describe("cross-repo delivery", () => {
  it("opens one draft PR per changed repo in plan order and links them to each other", async () => {
    const { ports, calls } = twoRepos();
    const result = await run(ports, "mr-prs");
    expect(calls.published.map((entry) => [entry.repo, entry.title])).toEqual([
      ["api", "IB-123: Fix grade rounding. [api]"],
      ["web", "IB-123: Fix grade rounding. [web]"],
    ]);
    // web was opened second, so it already links to api; api is edited afterwards to link to web
    expect(calls.published[1].body).toContain("api: https://github.com/acme/api/pull/7");
    expect(calls.updated).toHaveLength(1);
    expect(calls.updated[0].repo).toBe("api");
    expect(calls.updated[0].body).toContain("web: https://github.com/acme/web/pull/8");
    expect(calls.updated[0].body).toContain(CONTRACT);
    expect(result.repos.api.prUrl).toBe("https://github.com/acme/api/pull/7");
    expect(result.repos.web.prUrl).toBe("https://github.com/acme/web/pull/8");
  });

  it("commits and publishes only repos that changed, and links nothing when only one did", async () => {
    const { ports, calls } = twoRepos({}, { web: { changedFiles: [] } });
    const result = await run(ports, "mr-one-changed");
    expect(calls.commitRepos).toEqual(["api"]);
    expect(calls.published.map((entry) => entry.repo)).toEqual(["api"]);
    expect(calls.updated).toHaveLength(0);
    expect(result.status).toBe("published");
  });

  it("stops without committing when no repo changed at all", async () => {
    const { ports, calls } = twoRepos({}, { api: { changedFiles: [] }, web: { changedFiles: [] } });
    const result = await run(ports, "mr-none-changed");
    expect(result.status).toBe("needs_human");
    expect(calls.commits).toHaveLength(0);
    expect(calls.published).toHaveLength(0);
  });

  it("asks once for all repos before pushing any", async () => {
    const { ports, calls } = twoRepos();
    const graph = buildGraph(ports);
    const config = { configurable: { thread_id: "mr-ask" } };
    const paused = await graph.invoke(startState({ publish: "ask" }), config);
    const [request] = interrupts(paused) as Array<{ value: { kind: string; repos: Array<{ repo: string }> } }>;
    expect(request.value.repos.map((entry) => entry.repo)).toEqual(["api", "web"]);
    expect(calls.published).toHaveLength(0);
    expect((await graph.invoke(new Command({ resume: true }), config)).status).toBe("published");
    expect(calls.published).toHaveLength(2);
  });

  it("records per-repo results in the ledger", async () => {
    const { ports } = twoRepos();
    const result = await run(ports, "mr-ledger");
    const ledger = buildLedger(result, { runId: "r", repos: ["api", "web"], startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z" });
    expect(ledger.contract).toBe(CONTRACT);
    expect(ledger.repoResults.map((entry) => [entry.repo, entry.prUrl])).toEqual([
      ["api", "https://github.com/acme/api/pull/7"],
      ["web", "https://github.com/acme/web/pull/8"],
    ]);
    expect(ledger.durationMs).toBe(60_000);
  });
});
