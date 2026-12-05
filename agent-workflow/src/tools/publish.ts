import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PublishRequest } from "../ports.js";
import { push } from "./git.js";
import { quote, runCommand } from "./shell.js";

async function withTempFile<T>(name: string, content: string, use: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agent-pr-"));
  const file = path.join(dir, name);
  try {
    await writeFile(file, content);
    return await use(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Pushes the branch and opens a draft PR with gh. Draft keeps a human review as the last gate.
export async function publishDraftPr({ repoPath, branch, baseBranch, title, body }: PublishRequest): Promise<string> {
  await push(repoPath, branch);
  return withTempFile("body.md", body, async (bodyFile) => {
    const { code, output } = await runCommand(
      `gh pr create --draft --base ${quote(baseBranch)} --head ${quote(branch)} --title ${quote(title)} --body-file ${quote(bodyFile)}`,
      repoPath,
    );
    if (code !== 0) throw new Error(`gh pr create failed:\n${output}`);
    return output.trim().split(/\r?\n/).pop() ?? "";
  });
}

// Used after all PRs of a multi-repo change exist, so each body can link to the others.
export async function updatePrBody({ repoPath, prUrl, body }: { repoPath: string; prUrl: string; body: string }): Promise<void> {
  await withTempFile("body.md", body, async (bodyFile) => {
    const { code, output } = await runCommand(`gh pr edit ${quote(prUrl)} --body-file ${quote(bodyFile)}`, repoPath);
    if (code !== 0) throw new Error(`gh pr edit failed:\n${output}`);
  });
}
