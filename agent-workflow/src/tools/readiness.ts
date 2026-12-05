import { existsSync } from "node:fs";
import path from "node:path";
import type { TargetConfig } from "../config.js";
import type { RepoReadiness } from "../state.js";
import { resolveBaseRef } from "./git.js";
import { resolveNodeEnv } from "./nodeEnv.js";
import { runCommand } from "./shell.js";

const SHELL_BUILTINS = new Set(["cd", "echo", "set", "exit", "true", "false", "pushd", "popd", "export", "test", "type"]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

// The programs a shell command will launch: the first word of each `&&`, `||`, `;` or `|` segment,
// skipping env assignments (FOO=1 cmd) and builtins such as `cd`.
export function executablesOf(command: string): string[] {
  const found = command
    .split(/&&|\|\||;|\|/)
    .map((segment) => segment.trim().split(/\s+/).filter((word) => !ENV_ASSIGNMENT.test(word))[0])
    .filter((word): word is string => Boolean(word))
    .map((word) => word.replace(/^["']|["']$/g, ""))
    .filter((word) => !SHELL_BUILTINS.has(word) && !word.includes("{files}"));
  return [...new Set(found)];
}

const WRAPPER_SUFFIXES = ["", ".bat", ".cmd", ".exe"];

// The folder a command runs in: detection prefixes sub-project checks with `cd "folder" &&`.
export function workingFolderOf(command: string): string {
  return command.match(/^\s*cd\s+"?([^"&]+?)"?\s*&&/)?.[1] ?? "";
}

async function isInstalled(executable: string, folder: string): Promise<boolean> {
  // Wrappers such as gradlew or ./scripts/run ship inside the repo rather than on PATH.
  const local = executable.replace(/^\.[\\/]/, "");
  if (WRAPPER_SUFFIXES.some((suffix) => existsSync(path.join(folder, `${local}${suffix}`)))) return true;
  const lookup = process.platform === "win32" ? `where ${executable}` : `command -v ${executable}`;
  return (await runCommand(lookup, folder)).code === 0;
}

// "Repo access and tests" from the delivery process: can we reach the code, and could we verify a
// change at all? Missing tooling is a warning rather than a blocker because installs may provide it.
export async function checkRepoEnvironment(target: TargetConfig): Promise<RepoReadiness> {
  const blockers: string[] = [];
  const warnings: string[] = [];

  try {
    await resolveBaseRef(target.repoPath, target.baseBranch);
  } catch {
    blockers.push(`Base branch "${target.baseBranch}" cannot be found in ${target.repoPath}`);
  }

  if (target.checks.length === 0) warnings.push("No automated checks detected, so nothing would verify the code; add `checks` to .agent-workflow.yaml");
  const commands = [...target.checks.map((check) => ({ label: `check "${check.name}"`, command: check.command })), ...(target.e2e ? [{ label: "the browser-test server", command: target.e2e.startCommand }] : [])];
  for (const { label, command } of commands) {
    const folder = path.join(target.repoPath, workingFolderOf(command));
    for (const executable of executablesOf(command)) {
      if (!(await isInstalled(executable, folder))) warnings.push(`${label} runs \`${executable}\`, which is not installed or not on PATH`);
    }
  }

  const node = resolveNodeEnv(target.nodeVersion);
  if (node.note?.includes("not installed")) warnings.push(node.note);
  if (target.guidanceFiles.length === 0) warnings.push("No AGENTS.md, CLAUDE.md or CONTRIBUTING.md found; the agents will rely on code conventions alone");
  return { repo: target.name, blockers, warnings };
}
