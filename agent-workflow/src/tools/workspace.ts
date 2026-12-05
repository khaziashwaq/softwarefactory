import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { TargetConfig } from "../config.js";
import { addWorktree, git, resolveBaseRef } from "./git.js";
import { resolveNodeEnv } from "./nodeEnv.js";
import { runCommand } from "./shell.js";

const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

const safeName = (text: string) => text.replace(/[^a-zA-Z0-9._-]+/g, "-");

// Work happens in a git worktree beside the user's repo, so their working tree, branch and
// uncommitted edits are never touched. Dependencies are installed fresh when the repo needs them.
export async function prepareWorkspace(
  target: TargetConfig,
  branch: string,
  workRoot: string,
): Promise<{ repoPath: string; baseRef: string; notes: string[] }> {
  const notes: string[] = [];
  const baseRef = await resolveBaseRef(target.repoPath, target.baseBranch);
  const parent = path.join(workRoot, safeName(target.name));
  await mkdir(parent, { recursive: true });
  const repoPath = path.join(parent, safeName(branch));
  if (existsSync(repoPath)) throw new Error(`Worktree already exists: ${repoPath}. Remove it or pick a different ticket.`);
  await addWorktree(target.repoPath, repoPath, branch, baseRef);
  notes.push(`worktree from ${baseRef}`);

  const nodeEnv = resolveNodeEnv(target.nodeVersion);
  if (nodeEnv.note) notes.push(nodeEnv.note);
  if (target.installCommand && !existsSync(path.join(repoPath, "node_modules"))) {
    const { code, output } = await runCommand(target.installCommand, repoPath, { env: nodeEnv.env, timeoutMs: INSTALL_TIMEOUT_MS });
    if (code !== 0) throw new Error(`Install failed (${target.installCommand}):\n${output}`);
    notes.push(`installed dependencies with "${target.installCommand}"`);
    // Installs can create or rewrite lockfiles; those are not part of the ticket's change.
    const stray = (await git(repoPath, "status --porcelain")).split(/\r?\n/).filter(Boolean);
    if (stray.length > 0) {
      await git(repoPath, "checkout -- .");
      await git(repoPath, "clean -fd");
      notes.push(`discarded ${stray.length} install side effect(s) so they are not committed`);
    }
  }
  return { repoPath, baseRef, notes };
}
