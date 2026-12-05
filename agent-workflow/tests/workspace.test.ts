import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTarget } from "../src/config.js";
import { resolveTarget } from "../src/target.js";
import { changedFiles, commitAll, git, resolveBaseRef, stagedDiff } from "../src/tools/git.js";
import { prepareWorkspace } from "../src/tools/workspace.js";

let tmp: string;
let repo: string;
let workRoot: string;

async function write(root: string, file: string, content: string) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), content);
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "agent-git-"));
  repo = path.join(tmp, "app");
  workRoot = path.join(tmp, "work");
  await mkdir(repo);
  await git(repo, "init -b main");
  await git(repo, "config user.name Tester");
  await git(repo, "config user.email tester@example.com");
  await write(repo, "src/rounding.ts", "export const round = (n: number) => Math.floor(n);\n");
  await write(repo, "package.json", JSON.stringify({ scripts: { test: "echo ok" } }));
  await write(repo, ".gitignore", "node_modules\n");
  await git(repo, "add -A");
  await git(repo, 'commit -m "initial"');
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe("isolated workspace", () => {
  it("works in a separate worktree and leaves the user's repo and uncommitted edits alone", async () => {
    await write(repo, "src/rounding.ts", "// user's unfinished edit\n");
    const target = buildTarget("app", repo, { baseBranch: "main" });

    const { repoPath, baseRef } = await prepareWorkspace(target, "agent/IB-1-fix", workRoot);
    expect(repoPath.startsWith(workRoot)).toBe(true);
    expect(baseRef).toBe("main");
    expect(await readFile(path.join(repoPath, "src/rounding.ts"), "utf8")).toContain("Math.floor");
    expect(await git(repo, "branch --show-current")).toBe("main");
    expect(await readFile(path.join(repo, "src/rounding.ts"), "utf8")).toBe("// user's unfinished edit\n");
  });

  it("reports changed and new files, shows them in the diff, and commits them on the agent branch", async () => {
    const target = buildTarget("app", repo, { baseBranch: "main" });
    const { repoPath, baseRef } = await prepareWorkspace(target, "agent/IB-2-fix", workRoot);
    await write(repoPath, "src/rounding.ts", "export const round = (n: number) => Math.round(n);\n");
    await write(repoPath, "src/rounding.test.ts", "// new test\n");

    expect((await changedFiles(repoPath, baseRef)).sort()).toEqual(["src/rounding.test.ts", "src/rounding.ts"]);
    const diff = await stagedDiff(repoPath, baseRef);
    expect(diff).toContain("+export const round = (n: number) => Math.round(n);");
    expect(diff).toContain("src/rounding.test.ts");

    const sha = await commitAll(repoPath, "IB-2: Fix rounding");
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await git(repoPath, "log -1 --format=%s")).toBe("IB-2: Fix rounding");
    expect(await git(repoPath, "branch --show-current")).toBe("agent/IB-2-fix");
    expect(await git(repo, "log -1 --format=%s main")).toBe("initial");
  });

  it("refuses to commit when the coder changed nothing", async () => {
    const target = buildTarget("app", repo, { baseBranch: "main" });
    const { repoPath } = await prepareWorkspace(target, "agent/IB-3-noop", workRoot);
    await expect(commitAll(repoPath, "nothing")).rejects.toThrow("Nothing to commit");
  });

  it("refuses to reuse an existing worktree", async () => {
    const target = buildTarget("app", repo, { baseBranch: "main" });
    await prepareWorkspace(target, "agent/IB-4-dup", workRoot);
    await expect(prepareWorkspace(target, "agent/IB-4-dup", workRoot)).rejects.toThrow();
  });

  it("fails clearly when the base branch does not exist", async () => {
    await expect(resolveBaseRef(repo, "nope")).rejects.toThrow('Base branch "nope" not found');
  });

  it("runs the install command only when dependencies are missing, and discards what it leaves behind", async () => {
    const target = buildTarget("app", repo, {
      baseBranch: "main",
      installCommand: "node -e \"const fs=require('fs');fs.writeFileSync('package-lock.json','{}');fs.mkdirSync('node_modules');fs.writeFileSync('node_modules/dep.js','x')\"",
    });
    const { repoPath, notes } = await prepareWorkspace(target, "agent/IB-5-install", workRoot);
    expect(existsSync(path.join(repoPath, "node_modules", "dep.js"))).toBe(true);
    expect(existsSync(path.join(repoPath, "package-lock.json"))).toBe(false);
    expect(notes.join(" ")).toContain("discarded 1 install side effect");
    expect(await changedFiles(repoPath, "main")).toEqual([]);
  });

  it("surfaces a failing install instead of continuing with a broken tree", async () => {
    const target = buildTarget("app", repo, { baseBranch: "main", installCommand: 'node -e "process.exit(3)"' });
    await expect(prepareWorkspace(target, "agent/IB-6-bad", workRoot)).rejects.toThrow("Install failed");
  });
});

describe("resolveTarget layering", () => {
  it("applies detection, then the tool's profile, then the repo's own file, in that priority", async () => {
    const profilesDir = path.join(tmp, "profiles");
    await write(profilesDir, "app/target.yaml", "branchPrefix: profile\nmaxDiffChars: 1000\n");
    await write(repo, ".agent-workflow.yaml", "branchPrefix: local\nfixSeverities: [high]\n");

    const { target, detection, profileUsed } = await resolveTarget({ repo, profilesDir, workRoot });
    expect(target.name).toBe("app");
    expect(target.baseBranch).toBe("main");
    expect(detection.ecosystems).toEqual(["node"]);
    expect(profileUsed).toBe(true);
    expect(target.branchPrefix).toBe("local");
    expect(target.maxDiffChars).toBe(1000);
    expect(target.fixSeverities).toEqual(["high"]);
    expect(target.checks.map((check) => check.name)).toEqual(["test"]);
  });

  it("rejects an invalid repo-local config with the file named", async () => {
    await write(repo, ".agent-workflow.yaml", "unknownKey: 1\n");
    await expect(resolveTarget({ repo, profilesDir: path.join(tmp, "none"), workRoot })).rejects.toThrow(".agent-workflow.yaml");
  });
});
