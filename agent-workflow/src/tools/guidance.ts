import { readFile } from "node:fs/promises";
import path from "node:path";
import type { TargetConfig } from "../config.js";

async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

export interface GuidanceDirs {
  // Generic developer and QA workflow shipped with the tool; applies to every repo.
  defaultsDir: string;
  // Per-repo profile folder; may hold extra dev-workflow.md and qa-workflow.md.
  profileDir: string;
}

// Repo guidance (for example AGENTS.md) is read from the repo at run time so it never drifts
// from a copy kept here. The workflow docs tell the agents how this team develops and verifies.
export async function readGuidance(target: TargetConfig, dirs: GuidanceDirs): Promise<string> {
  const sources = [
    ...target.guidanceFiles.map((file) => path.join(target.repoPath, file)),
    path.join(dirs.defaultsDir, "dev-workflow.md"),
    path.join(dirs.defaultsDir, "qa-workflow.md"),
    path.join(dirs.profileDir, "dev-workflow.md"),
    path.join(dirs.profileDir, "qa-workflow.md"),
  ];
  const sections = await Promise.all(
    sources.map(async (file) => {
      const text = await readIfPresent(file);
      return text ? `## ${path.basename(file)}\n${text}` : undefined;
    }),
  );
  return sections.filter(Boolean).join("\n\n");
}
