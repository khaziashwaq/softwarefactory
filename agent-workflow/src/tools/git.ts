import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { quote, runCommand } from "./shell.js";

export async function git(repoPath: string, args: string): Promise<string> {
  const { code, output } = await runCommand(`git ${args}`, repoPath);
  if (code !== 0) throw new Error(`git ${args} failed:\n${output}`);
  return output.trim();
}

const lines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const normalizePath = (file: string) => file.replace(/\\/g, "/");

async function refExists(repoPath: string, ref: string): Promise<boolean> {
  return (await runCommand(`git rev-parse --verify --quiet ${quote(ref)}`, repoPath)).code === 0;
}

// Prefers the remote tip so work starts from what the team has, not from a stale local branch.
export async function resolveBaseRef(repoPath: string, baseBranch: string): Promise<string> {
  for (const ref of [`origin/${baseBranch}`, baseBranch]) if (await refExists(repoPath, ref)) return ref;
  throw new Error(`Base branch "${baseBranch}" not found in ${repoPath}`);
}

export async function detectBaseBranch(repoPath: string): Promise<string | undefined> {
  const head = await runCommand("git symbolic-ref --short refs/remotes/origin/HEAD", repoPath);
  if (head.code === 0 && head.output.trim()) return head.output.trim().replace(/^origin\//, "");
  const local = await runCommand("git branch --list main master develop --format=%(refname:short)", repoPath);
  const branches = lines(local.output);
  return ["main", "master", "develop"].find((candidate) => branches.includes(candidate));
}

export const addWorktree = (repoPath: string, dir: string, branch: string, baseRef: string) =>
  git(repoPath, `worktree add -b ${quote(branch)} ${quote(dir)} ${quote(baseRef)}`);

export async function changedFiles(repoPath: string, baseRef: string): Promise<string[]> {
  const tracked = lines(await git(repoPath, `diff --name-only ${quote(baseRef)}`));
  const untracked = lines(await git(repoPath, "ls-files --others --exclude-standard"));
  return [...new Set([...tracked, ...untracked].map(normalizePath))];
}

// Staging first makes new files appear in the diff; this is the agent's own branch, so it is harmless.
export async function stagedDiff(repoPath: string, baseRef: string): Promise<string> {
  await git(repoPath, "add -A");
  return git(repoPath, `diff --cached ${quote(baseRef)}`);
}

export async function commitAll(repoPath: string, message: string): Promise<string> {
  await git(repoPath, "add -A");
  if (!(await git(repoPath, "status --porcelain"))) throw new Error("Nothing to commit: the coder made no changes");
  const dir = await mkdtemp(path.join(os.tmpdir(), "agent-commit-"));
  const messageFile = path.join(dir, "message.txt");
  try {
    await writeFile(messageFile, message);
    await git(repoPath, `commit -F ${quote(messageFile)}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return git(repoPath, "rev-parse HEAD");
}

export const push = (repoPath: string, branch: string) => git(repoPath, `push -u origin ${quote(branch)}`);
