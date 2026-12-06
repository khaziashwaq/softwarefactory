import { Command } from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buildGraph } from "../graph.js";
import type { Ports } from "../ports.js";
import type { WorkflowStateType } from "../state.js";

const approvalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("authorize"), ticketKey: z.string(), spec: z.unknown(), tier: z.enum(["low", "medium", "high"]), reasons: z.array(z.string()), readiness: z.unknown() }),
  z.object({ kind: z.literal("publish_approval"), repos: z.array(z.object({ repo: z.string(), branch: z.string(), title: z.string(), changedFiles: z.array(z.string()) })) }),
]);
export type Approval = z.infer<typeof approvalSchema> & { id: string };
export type DashboardEvent =
  | { type: "stage"; stage: string }
  | { type: "state"; state: WorkflowStateType }
  | { type: "approval"; approval: Approval }
  | { type: "completed"; state: WorkflowStateType }
  | { type: "sign_in"; url: string };

export async function runGraphSession(
  ports: Ports,
  input: Partial<WorkflowStateType>,
  runId: string,
  emit: (event: DashboardEvent) => void,
  decide: (approval: Approval) => Promise<boolean>,
): Promise<WorkflowStateType> {
  const graph = buildGraph(ports, undefined, (stage) => emit({ type: "stage", stage }));
  const config = { configurable: { thread_id: runId }, streamMode: "values" as const };
  let next: Partial<WorkflowStateType> | Command = input;
  for (;;) {
    for await (const state of await graph.stream(next, config)) emit({ type: "state", state });
    const snapshot = await graph.getState(config);
    const pending = snapshot.tasks.flatMap((task) => task.interrupts ?? []);
    if (!pending.length) return snapshot.values as WorkflowStateType;
    if (pending.length !== 1) throw new Error("The dashboard only supports one human decision at a time.");
    const approval: Approval = { ...approvalSchema.parse(pending[0].value), id: randomUUID() };
    emit({ type: "approval", approval });
    next = new Command({ resume: await decide(approval) });
  }
}
