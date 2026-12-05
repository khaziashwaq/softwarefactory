import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { CheckDefinition, TargetOverlay } from "../config.js";
import { detectBaseBranch } from "../tools/git.js";
import { detectDir } from "./ecosystems.js";
import type { DirDetection } from "./ecosystems.js";
import { GENERIC_HIGH_RISK, GENERIC_MEDIUM_RISK } from "./risk.js";

const GUIDANCE_CANDIDATES = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", ".github/copilot-instructions.md"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "target", "vendor", "coverage", "docs", "scripts", "test", "tests", "examples", "samples"]);

export interface Detection {
  overlay: TargetOverlay;
  ecosystems: string[];
  notes: string[];
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Re-roots a check detected in a sub-folder: run from that folder and only for files inside it.
function scopeToFolder(check: CheckDefinition, rel: string): CheckDefinition {
  const folder = escapeRegex(rel.replace(/\\/g, "/"));
  return {
    ...check,
    command: `cd "${rel}" && ${check.command}`,
    whenChanged: check.whenChanged ? `^${folder}/.*${check.whenChanged}` : `^${folder}/`,
  };
}

async function subFolders(repoPath: string): Promise<string[]> {
  const entries = await readdir(repoPath, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_DIRS.has(entry.name)).map((entry) => entry.name);
}

export async function detectRepo(repoPath: string): Promise<Detection> {
  const notes: string[] = [];
  const root = await detectDir(repoPath);
  const scoped: Array<{ rel?: string; detections: DirDetection[] }> = [{ detections: root }];

  // Full-stack repos often keep frontend/ and backend/ side by side. A root build that owns its
  // modules (workspaces, settings.gradle, a Maven parent, a Cargo workspace) already covers every
  // module of that kind, so only the other ecosystems are looked for in sub-folders.
  const covered = new Set(root.filter((entry) => entry.workspaceRoot).flatMap((entry) => entry.ecosystems));
  for (const rel of await subFolders(repoPath)) {
    const detections = (await detectDir(path.join(repoPath, rel))).filter((entry) => !entry.ecosystems.some((name) => covered.has(name)));
    if (detections.length > 0) scoped.push({ rel, detections });
  }

  const checks: CheckDefinition[] = [];
  const installs: string[] = [];
  const ecosystems = new Set<string>();
  let nodeVersion: string | undefined;
  for (const { rel, detections } of scoped) {
    for (const detection of detections) {
      detection.ecosystems.forEach((name) => ecosystems.add(rel ? `${name}:${rel}` : name));
      checks.push(...detection.checks.map((check) => (rel ? scopeToFolder(check, rel) : check)));
      if (detection.install) installs.push(rel ? `cd "${rel}" && ${detection.install}` : detection.install);
      nodeVersion ??= detection.nodeVersion;
    }
  }
  if (checks.length === 0) notes.push("no test/lint/typecheck commands detected; add `checks` to .agent-workflow.yaml");

  const baseBranch = await detectBaseBranch(repoPath);
  const guidanceFiles = GUIDANCE_CANDIDATES.filter((file) => existsSync(path.join(repoPath, file)));
  if (guidanceFiles.length === 0) notes.push("no AGENTS.md, CLAUDE.md or CONTRIBUTING.md found; the agents will rely on code conventions alone");

  const overlay: TargetOverlay = {
    ...(baseBranch ? { baseBranch } : {}),
    ...(nodeVersion ? { nodeVersion } : {}),
    ...(installs.length ? { installCommand: installs.join(" && ") } : {}),
    guidanceFiles,
    highRisk: GENERIC_HIGH_RISK,
    mediumRisk: GENERIC_MEDIUM_RISK,
    checks,
  };
  return { overlay, ecosystems: [...ecosystems], notes };
}
