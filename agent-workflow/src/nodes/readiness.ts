import { buildReadiness, formatReadiness } from "../gates/readiness.js";
import type { Ports } from "../ports.js";
import type { RepoReadiness, WorkflowStateType } from "../state.js";
import { withContext } from "./context.js";
import type { StateUpdate } from "./timed.js";

// Step 2 of the delivery process: decide whether this ticket can be worked at all, before spending
// anything on planning. Blockers stop the run; warnings travel on to the engineer who authorizes it.
export const createReadinessNode = (ports: Ports) => async (state: WorkflowStateType): Promise<StateUpdate> => {
  if (state.options.skipReadiness) return { log: ["readiness: skipped (--skip-readiness)"] };

  // Sequential: the checks look at the same machine (PATH, installed Node versions).
  const repos: RepoReadiness[] = [];
  for (const target of ports.repos) repos.push(await ports.checkRepo(target.name));
  const assessment = await ports.assessTicket({ ticket: withContext(state), guidance: await ports.readGuidance() });
  const report = buildReadiness(repos, assessment);

  const log = formatReadiness(report);
  return report.verdict === "blocked"
    ? { readiness: report, status: "needs_human", log: [...log, "readiness: stopping before any planning; fix the blockers or the ticket and run again"] }
    : { readiness: report, log };
};

export const routeAfterReadiness = (state: Pick<WorkflowStateType, "status">) => (state.status === "needs_human" ? "end" : "write_spec");
