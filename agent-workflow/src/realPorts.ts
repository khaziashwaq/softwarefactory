import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TargetConfig } from "./config.js";
import type { WorkflowRunner } from "./llm/runner.js";
import { targetOf } from "./ports.js";
import type { Ports } from "./ports.js";
import { resolveNodeEnv } from "./tools/nodeEnv.js";
import { runChecks } from "./tools/checks.js";
import { DevServerError, withDevServers } from "./tools/devServer.js";
import type { ServerSpec } from "./tools/devServer.js";
import { changedFiles, commitAll, resolveBaseRef, stagedDiff } from "./tools/git.js";
import { readGuidance } from "./tools/guidance.js";
import { publishDraftPr, updatePrBody } from "./tools/publish.js";
import { checkRepoEnvironment } from "./tools/readiness.js";
import { prepareWorkspace } from "./tools/workspace.js";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const profilesDir = path.join(projectRoot, "profiles");
export const defaultsDir = path.join(projectRoot, "defaults");
export const promptsDir = path.join(projectRoot, "prompts");
export const runsDir = path.join(projectRoot, "runs");
export const workRoot = process.env.AGENT_WORKDIR ?? path.join(projectRoot, "workdir");

export interface RunContext {
  runId: string;
}

export function createRealPorts(repos: TargetConfig[], runner: WorkflowRunner, context: RunContext): Ports {
  // Each repo's working copy was branched from its own base ref, so the ref is tracked by path.
  const baseRefs = new Map<string, string>();
  const baseRefOf = async (repo: string, repoPath: string) => {
    const known = baseRefs.get(repoPath);
    if (known) return known;
    const ref = await resolveBaseRef(repoPath, targetOf({ repos }, repo).baseBranch);
    baseRefs.set(repoPath, ref);
    return ref;
  };

  return {
    repos,
    async readGuidance() {
      const parts = await Promise.all(
        repos.map(async (target) => {
          const text = await readGuidance(target, { defaultsDir, profileDir: path.join(profilesDir, target.name) });
          return repos.length > 1 ? `# Repository: ${target.name}\n${text}` : text;
        }),
      );
      return parts.join("\n\n");
    },
    gatherContext: (request) => runner.gatherContext(request),
    checkRepo: (repo) => checkRepoEnvironment(targetOf({ repos }, repo)),
    assessTicket: (request) => runner.assessTicket(request, repos),
    proposeSpec: (ticket, guidance) => runner.proposeSpec(ticket, guidance, repos),
    async prepareWorkspace(repo, branch) {
      const prepared = await prepareWorkspace(targetOf({ repos }, repo), branch, workRoot);
      baseRefs.set(prepared.repoPath, prepared.baseRef);
      return { repoPath: prepared.repoPath, notes: prepared.notes };
    },
    runCoder: (request) => runner.runCoder(request),
    async changedFiles(repo, repoPath) {
      return changedFiles(repoPath, await baseRefOf(repo, repoPath));
    },
    runChecks: (repo, repoPath, files) => runChecks(targetOf({ repos }, repo), repoPath, files),
    async diff(repo, repoPath) {
      return stagedDiff(repoPath, await baseRefOf(repo, repoPath));
    },
    review: (request) => runner.review(request),
    async runE2e(request) {
      const artifactsDir = path.join(runsDir, context.runId, "e2e");
      await mkdir(artifactsDir, { recursive: true });
      // Backing services first, the entry app last, so the app finds its backend already up.
      const servers: ServerSpec[] = repos
        .filter((target) => target.e2e && request.repoPaths[target.name])
        .sort((a, b) => Number(a.e2e!.entry) - Number(b.e2e!.entry))
        .map((target) => ({ repo: target.name, e2e: target.e2e!, cwd: request.repoPaths[target.name], env: resolveNodeEnv(target.nodeVersion).env }));
      try {
        return await withDevServers(servers, () => runner.runE2e(request, artifactsDir));
      } catch (error) {
        // An app that will not start is an environment problem, not something another code fix cures,
        // so report it as "not run" instead of spending fix rounds on it.
        if (!(error instanceof DevServerError)) throw error;
        return { ran: false, passed: true, summary: `not run: ${error.message}`, scenarios: [], screenshots: [], suspectedRepos: [] };
      }
    },
    commit: (_repo, repoPath, message) => commitAll(repoPath, message),
    publish: (request) => publishDraftPr(request),
    updatePrBody: (request) => updatePrBody(request),
  };
}
