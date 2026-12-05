import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { buildTarget, profileFile, readOverlay } from "./config.js";
import type { TargetConfig } from "./config.js";
import { detectRepo } from "./detect/index.js";
import type { Detection } from "./detect/index.js";
import { git } from "./tools/git.js";
import { quote, runCommand } from "./tools/shell.js";

export interface ResolveOptions {
  repo: string;
  profile?: string;
  profilesDir: string;
  workRoot: string;
}

export interface ResolvedTarget {
  target: TargetConfig;
  detection: Detection;
  profileUsed: boolean;
}

const isRemote = (repo: string) => /^(https?:\/\/|ssh:\/\/|git@)/i.test(repo);
const repoNameOf = (repo: string) => path.basename(repo.replace(/[\\/]+$/, "")).replace(/\.git$/i, "");

async function localCheckout(options: ResolveOptions): Promise<string> {
  if (!isRemote(options.repo)) {
    const start = path.resolve(options.repo);
    // --show-cdup is relative, unlike --show-toplevel, which some Windows gits print as /c/... paths.
    const cdup = await git(start, "rev-parse --show-cdup");
    return path.resolve(start, cdup);
  }
  const clones = path.join(options.workRoot, "clones");
  await mkdir(clones, { recursive: true });
  const dest = path.join(clones, repoNameOf(options.repo));
  if (existsSync(dest)) {
    await git(dest, "fetch --prune origin");
  } else {
    const { code, output } = await runCommand(`git clone ${quote(options.repo)} ${quote(dest)}`, clones);
    if (code !== 0) throw new Error(`git clone failed:\n${output}`);
  }
  return dest;
}

// Layers, lowest to highest priority: auto-detection, an optional profile kept with this tool,
// and an optional .agent-workflow.yaml committed in the repo itself.
export async function resolveTarget(options: ResolveOptions): Promise<ResolvedTarget> {
  const repoPath = await localCheckout(options);
  const name = options.profile ?? repoNameOf(repoPath);
  const detection = await detectRepo(repoPath);
  const profile = await readOverlay(profileFile(options.profilesDir, name));
  const local = await readOverlay(path.join(repoPath, ".agent-workflow.yaml"));
  return { target: { ...buildTarget(name, repoPath, detection.overlay, profile, local), ecosystems: detection.ecosystems }, detection, profileUsed: Boolean(profile) };
}
