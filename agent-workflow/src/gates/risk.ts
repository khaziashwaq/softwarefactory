import type { TargetConfig } from "../config.js";

export type RiskTier = "low" | "medium" | "high";

export interface RiskAssessment {
  tier: RiskTier;
  reasons: string[];
}

const normalize = (file: string) => file.replace(/\\/g, "/");

function matchingReasons(files: string[], rules: TargetConfig["highRisk"]): string[] {
  return rules
    .filter(({ pattern }) => {
      const regex = new RegExp(pattern, "i");
      return files.some((file) => regex.test(file));
    })
    .map(({ reason }) => reason);
}

// Deterministic on purpose: the model proposes files, but the tier is decided by the target's rules.
export function assessRisk(changedFiles: string[], target: TargetConfig): RiskAssessment {
  const files = changedFiles.map(normalize);
  const high = matchingReasons(files, target.highRisk);
  if (high.length > 0) return { tier: "high", reasons: high };
  const medium = matchingReasons(files, target.mediumRisk);
  if (medium.length > 0) return { tier: "medium", reasons: medium };
  return { tier: "low", reasons: ["no sensitive paths matched"] };
}
