import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { WorkflowStateType } from "./state.js";

export interface LedgerMeta {
  runId: string;
  repos: string[];
  startedAt: string;
  endedAt: string;
}

// One JSON file per run: enough to audit what happened and to compute throughput and outcome metrics later.
export function buildLedger(state: WorkflowStateType, meta: LedgerMeta) {
  return {
    ...meta,
    durationMs: Date.parse(meta.endedAt) - Date.parse(meta.startedAt),
    status: state.status,
    ticketKey: state.ticketKey,
    risk: state.risk,
    readiness: state.readiness,
    authorizedBy: state.authorizedBy,
    fixAttemptsUsed: state.round,
    maxRounds: state.maxRounds,
    contract: state.spec?.contract ?? "",
    repoResults: Object.entries(state.repos).map(([repo, current]) => ({
      repo,
      branch: current.branch,
      commitSha: current.commitSha,
      prUrl: current.prUrl,
      changedFiles: current.changedFiles,
      checks: current.checkResults.map(({ name, passed }) => ({ name, passed })),
    })),
    findings: state.findings,
    context: state.context.map(({ title, url, kind, requestedUrl, content }) => ({ title, url, kind, requestedUrl, chars: content.length })),
    e2e: state.e2e,
    stageTimings: state.timings,
    log: state.log,
  };
}

export async function writeLedger(runsDir: string, state: WorkflowStateType, meta: LedgerMeta): Promise<string> {
  const dir = path.join(runsDir, meta.runId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "ledger.json");
  await writeFile(file, JSON.stringify(buildLedger(state, meta), null, 2));
  return file;
}
