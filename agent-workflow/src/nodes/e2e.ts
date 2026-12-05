import { readFile } from "node:fs/promises";
import path from "node:path";
import type { E2eService, Ports } from "../ports.js";
import type { WorkflowStateType } from "../state.js";
import type { StateUpdate } from "./timed.js";

async function readNotes(repoPath: string, notesFile?: string): Promise<string> {
  if (!notesFile) return "";
  try {
    return await readFile(path.join(repoPath, notesFile), "utf8");
  } catch {
    return "";
  }
}

// Starts every repo's service that has an e2e config (backends before the app that uses them) and
// hands the browser agent the entry URL plus the notes each repo keeps about logging in and test data.
export const createE2eNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  if (!state.spec) throw new Error("e2e reached without a spec");
  const withE2e = ports.repos.filter((target) => target.e2e);
  if (withE2e.length === 0) throw new Error("e2e reached without any e2e config");

  const services: E2eService[] = withE2e.map((target) => ({ repo: target.name, url: target.e2e!.url, entry: target.e2e!.entry }));
  const notes = (
    await Promise.all(
      withE2e.map(async (target) => {
        const text = await readNotes(state.repos[target.name]?.repoPath ?? target.repoPath, target.e2e!.notesFile);
        return text ? `### ${target.name}\n${text}` : "";
      }),
    )
  )
    .filter(Boolean)
    .join("\n\n");
  const repoPaths = Object.fromEntries(Object.entries(state.repos).map(([repo, current]) => [repo, current.repoPath]));
  const report = await ports.runE2e({ spec: state.spec, services, notes, repoPaths });
  const passedCount = report.scenarios.filter((scenario) => scenario.passed).length;
  // The model sometimes returns an empty summary; the counts are always known.
  const summary = report.summary.trim() || `${passedCount}/${report.scenarios.length} scenario(s) passed`;
  return { e2e: { ...report, summary }, log: [`e2e: ${report.passed ? "passed" : "failed"} (${report.scenarios.length} scenario(s)): ${summary}`] };
};
