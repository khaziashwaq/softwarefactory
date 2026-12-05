import path from "node:path";
import type { CheckDefinition, TargetConfig } from "../config.js";
import type { CheckResult } from "../state.js";
import { resolveNodeEnv } from "./nodeEnv.js";
import { quote, runCommand } from "./shell.js";

const CHECK_TIMEOUT_MS = 30 * 60 * 1000;

// A check with `whenChanged` runs only for matching files, and `{files}` expands to exactly those
// as absolute paths, because tools such as `yarn workspace x run test` start in the workspace folder.
export function planChecks(checks: CheckDefinition[], changedFiles: string[], repoPath: string): Array<{ name: string; command: string }> {
  return checks.flatMap((check) => {
    if (!check.whenChanged) return [{ name: check.name, command: check.command }];
    const regex = new RegExp(check.whenChanged, "i");
    const matching = changedFiles.filter((file) => regex.test(file)).map((file) => path.resolve(repoPath, file));
    if (matching.length === 0) return [];
    return [{ name: check.name, command: check.command.replace("{files}", matching.map(quote).join(" ")) }];
  });
}

export async function runChecks(target: TargetConfig, repoPath: string, changedFiles: string[]): Promise<CheckResult[]> {
  const { env } = resolveNodeEnv(target.nodeVersion);
  const results: CheckResult[] = [];
  // Sequential on purpose: the checks share node_modules and caches in the working copy.
  for (const { name, command } of planChecks(target.checks, changedFiles, repoPath)) {
    const { code, output } = await runCommand(command, repoPath, { env, timeoutMs: CHECK_TIMEOUT_MS });
    results.push({ name, passed: code === 0, output });
  }
  return results;
}
