import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const riskRuleSchema = z.object({ pattern: z.string().min(1), reason: z.string().min(1) });

const checkSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  // When set, the command only runs if a changed file matches; {files} expands to those files.
  whenChanged: z.string().optional(),
});

const e2eSchema = z.object({
  // Long-running command that serves the app, run from the working copy.
  startCommand: z.string().min(1),
  url: z.string().url(),
  readyTimeoutSec: z.number().int().positive().default(120),
  // Repo-relative markdown with login, seed data and navigation hints for the browser agent.
  notesFile: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  // False for a backing service (API, worker): it is started and awaited, but the browser opens the entry app.
  entry: z.boolean().default(true),
});

const severitySchema = z.enum(["high", "medium", "low"]);

// Every field is optional so detection, a profile and a repo-local file can each supply a subset.
export const overlaySchema = z
  .object({
    baseBranch: z.string(),
    branchPrefix: z.string(),
    // Matches ticket keys such as IB-123; the key is carried into branch and PR title.
    ticketKeyPattern: z.string(),
    nodeVersion: z.string(),
    installCommand: z.string(),
    guidanceFiles: z.array(z.string()),
    highRisk: z.array(riskRuleSchema),
    mediumRisk: z.array(riskRuleSchema),
    checks: z.array(checkSchema),
    uiPattern: z.string(),
    fixSeverities: z.array(severitySchema),
    maxDiffChars: z.number().int().positive(),
    e2e: e2eSchema,
    // One line on what this repo is, shown to the planner when a ticket may span several repos.
    description: z.string(),
  })
  .partial()
  .strict();

export type TargetOverlay = z.infer<typeof overlaySchema>;
export type Severity = z.infer<typeof severitySchema>;
export type E2eConfig = z.infer<typeof e2eSchema>;
export type RiskRule = z.infer<typeof riskRuleSchema>;
export type CheckDefinition = z.infer<typeof checkSchema>;

export interface TargetConfig {
  name: string;
  // The user's repository, never modified. Work happens in a separate worktree or clone.
  repoPath: string;
  baseBranch: string;
  branchPrefix: string;
  ticketKeyPattern: string;
  nodeVersion?: string;
  installCommand?: string;
  guidanceFiles: string[];
  highRisk: RiskRule[];
  mediumRisk: RiskRule[];
  checks: CheckDefinition[];
  uiPattern: string;
  fixSeverities: Severity[];
  maxDiffChars: number;
  e2e?: E2eConfig;
  description?: string;
  // Filled from auto-detection; tells the planner what kind of repo this is.
  ecosystems?: string[];
}

export const DEFAULTS = {
  baseBranch: "main",
  branchPrefix: "agent",
  ticketKeyPattern: "[A-Z][A-Z0-9]+-\\d+",
  guidanceFiles: [] as string[],
  highRisk: [] as RiskRule[],
  mediumRisk: [] as RiskRule[],
  checks: [] as CheckDefinition[],
  uiPattern: "\\.(tsx|jsx|vue|svelte|css|scss|sass|less|html)$",
  fixSeverities: ["high", "medium"] as Severity[],
  maxDiffChars: 60_000,
};

// Later overlays win key by key; arrays replace rather than concatenate so a profile can narrow rules.
export function mergeOverlays(...overlays: Array<TargetOverlay | undefined>): TargetOverlay {
  const merged: Record<string, unknown> = {};
  for (const overlay of overlays) {
    for (const [key, value] of Object.entries(overlay ?? {})) if (value !== undefined) merged[key] = value;
  }
  return merged as TargetOverlay;
}

export function buildTarget(name: string, repoPath: string, ...overlays: Array<TargetOverlay | undefined>): TargetConfig {
  return { ...DEFAULTS, ...mergeOverlays(...overlays), name, repoPath };
}

export async function readOverlay(file: string): Promise<TargetOverlay | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  const result = overlaySchema.safeParse(parse(raw) ?? {});
  if (!result.success) throw new Error(`Invalid config ${file}: ${result.error.message}`);
  return result.data;
}

export const profileFile = (profilesDir: string, profile: string) => path.join(profilesDir, profile, "target.yaml");
