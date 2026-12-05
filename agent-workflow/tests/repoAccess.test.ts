import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTarget } from "../src/config.js";
import type { TargetOverlay } from "../src/config.js";
import { git } from "../src/tools/git.js";
import { checkRepoEnvironment, executablesOf, workingFolderOf } from "../src/tools/readiness.js";

describe("workingFolderOf", () => {
  it("reads the folder a sub-project check runs in", () => {
    expect(workingFolderOf('cd "kernel" && gradlew test')).toBe("kernel");
    expect(workingFolderOf("gradlew test")).toBe("");
  });
});

describe("executablesOf", () => {
  it("finds the program in each part of a compound command", () => {
    expect(executablesOf("yarn workspace grading run test --findRelatedTests {files}")).toEqual(["yarn"]);
    expect(executablesOf('cd "web" && npx vitest related --run {files}')).toEqual(["npx"]);
    expect(executablesOf("yarn test:all && yarn test:rubrics")).toEqual(["yarn"]);
    expect(executablesOf("python -m pytest -q | tee out.txt")).toEqual(["python", "tee"]);
  });

  it("skips env assignments, shell builtins and quotes", () => {
    expect(executablesOf("NODE_ENV=test jest --ci")).toEqual(["jest"]);
    expect(executablesOf('echo ready && "gradlew" test')).toEqual(["gradlew"]);
  });
});

let tmp: string;
let repo: string;

async function write(file: string, content = "") {
  await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
  await writeFile(path.join(repo, file), content);
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "agent-ready-"));
  repo = path.join(tmp, "app");
  await mkdir(repo);
  await git(repo, "init -b main");
  await git(repo, "config user.name Tester");
  await git(repo, "config user.email tester@example.com");
  await write("README.md", "x");
  await git(repo, "add -A");
  await git(repo, 'commit -m "initial"');
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const target = (overlay: TargetOverlay = {}) => buildTarget("app", repo, { baseBranch: "main", guidanceFiles: ["AGENTS.md"], checks: [{ name: "node", command: "node --version" }], ...overlay });

describe("checkRepoEnvironment", () => {
  it("passes a reachable repo whose check programs are installed", async () => {
    expect(await checkRepoEnvironment(target())).toEqual({ repo: "app", blockers: [], warnings: [] });
  });

  it("blocks when the base branch cannot be found", async () => {
    const result = await checkRepoEnvironment(target({ baseBranch: "no-such-branch" }));
    expect(result.blockers).toEqual([expect.stringContaining('Base branch "no-such-branch" cannot be found')]);
  });

  it("warns when there are no checks, so nothing would verify the code", async () => {
    const result = await checkRepoEnvironment(target({ checks: [] }));
    expect(result.warnings.join("\n")).toContain("No automated checks detected");
  });

  it("warns, naming the check, when a program a check needs is not installed", async () => {
    const result = await checkRepoEnvironment(target({ checks: [{ name: "tests", command: "definitely-not-installed-xyz run {files}" }] }));
    expect(result.warnings).toEqual(['check "tests" runs `definitely-not-installed-xyz`, which is not installed or not on PATH']);
    expect(result.blockers).toEqual([]);
  });

  it("accepts a wrapper script that ships in the repo, such as gradlew", async () => {
    await write("gradlew", "#!/bin/sh");
    await write("gradlew.bat", "@echo off");
    expect((await checkRepoEnvironment(target({ checks: [{ name: "gradle", command: "gradlew test" }] }))).warnings).toEqual([]);
  });

  it("looks for a wrapper in the folder the check runs in, not just the repo root", async () => {
    await write("gradlew", "#!/bin/sh");
    await write("gradlew.bat", "@echo off");
    await mkdir(path.join(repo, "sub"));
    const result = await checkRepoEnvironment(target({ checks: [{ name: "sub-tests", command: 'cd "sub" && gradlew test' }] }));
    expect(result.warnings).toEqual(['check "sub-tests" runs `gradlew`, which is not installed or not on PATH']);
  });

  it("also checks the program that starts the browser-test server", async () => {
    const result = await checkRepoEnvironment(target({ e2e: { startCommand: "definitely-not-installed-xyz serve", url: "http://localhost:1", readyTimeoutSec: 5, entry: true } }));
    expect(result.warnings.join("\n")).toContain("the browser-test server runs `definitely-not-installed-xyz`");
  });

  it("warns when the pinned Node version is not installed, and when there is no guidance file", async () => {
    const result = await checkRepoEnvironment(target({ nodeVersion: "1.2.3", guidanceFiles: [] }));
    expect(result.warnings.join("\n")).toContain("Node 1.2.3 is pinned by the repo but not installed");
    expect(result.warnings.join("\n")).toContain("No AGENTS.md, CLAUDE.md or CONTRIBUTING.md found");
  });
});
