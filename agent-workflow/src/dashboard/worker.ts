import { createInterface } from "node:readline";
import { z } from "zod";
import { createRunner } from "../llm/runner.js";
import { createRealPorts, profilesDir, promptsDir, runsDir, workRoot } from "../realPorts.js";
import { resolveTarget } from "../target.js";
import { resolveTicket } from "../tools/ticket.js";
import { writeLedger } from "../ledger.js";
import { runGraphSession } from "./session.js";
import type { Approval } from "./session.js";

const startSchema = z.object({
  type: z.literal("start"),
  runId: z.string().uuid(),
  repos: z.array(z.string().min(1)).min(1).max(5),
  ticket: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("text"), text: z.string().min(1).max(40000) }),
    z.object({ kind: z.literal("jira"), key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/) }),
    z.object({ kind: z.literal("github"), number: z.string().regex(/^[1-9]\d*$/) }),
  ]),
  provider: z.enum(["copilot", "claude"]),
  model: z.string().optional(),
  profile: z.string().regex(/^[A-Za-z0-9_-]+$/).optional(),
  maxRounds: z.number().int().min(0).max(20),
  skipE2e: z.boolean(),
  atlassian: z.boolean(),
});
const decisionSchema = z.object({ type: z.literal("decision"), approvalId: z.string().uuid(), approved: z.boolean() });
const send = (event: object) => process.stdout.write(`${JSON.stringify(event)}\n`);
console.log = (...args) => console.error(...args);
const lines = createInterface({ input: process.stdin });
let pending: { approval: Approval; resolve: (approved: boolean) => void } | undefined;
let started = false;

async function start(request: z.infer<typeof startSchema>) {
  if (request.profile && request.repos.length > 1) throw new Error("A profile can only be selected for a single repository.");
  send({ type: "stage", stage: "resolving_ticket" });
  const resolved = [];
  for (const repo of request.repos) resolved.push(await resolveTarget({ repo, profile: request.profile, profilesDir, workRoot }));
  const targets = resolved.map((entry) => entry.target);
  if (new Set(targets.map((target) => target.name)).size !== targets.length) throw new Error("Repositories must have distinct names.");
  const ticket = await resolveTicket(request.ticket, targets[0].repoPath);
  const startedAt = new Date().toISOString();
  const runner = await createRunner(request.provider, promptsDir, {
    model: request.model,
    atlassianUrl: process.env.ATLASSIAN_MCP_URL,
    onSignIn: (url) => send({ type: "sign_in", url }),
  });
  let completed;
  try {
    const state = await runGraphSession(createRealPorts(targets, runner, { runId: request.runId }), {
      ticket: ticket.text,
      jiraKey: ticket.jiraKey ?? "",
      maxRounds: request.maxRounds,
      options: { skipE2e: request.skipE2e, publish: "ask", authorize: "ask", atlassian: request.atlassian, skipReadiness: false },
    }, request.runId, send, (approval) => new Promise((resolve) => { pending = { approval, resolve }; }));
    await writeLedger(runsDir, state, { runId: request.runId, repos: targets.map((target) => target.name), startedAt, endedAt: new Date().toISOString() });
    completed = state;
  } finally {
    await runner.close();
    lines.close();
    process.stdin.destroy();
  }
  send({ type: "completed", state: completed });
}

lines.on("line", (line) => {
  try {
    const message: unknown = JSON.parse(line);
    if (!started) {
      const request = startSchema.parse(message);
      started = true;
      void start(request).catch((error: unknown) => {
        send({ type: "error", message: error instanceof Error ? error.message : String(error) });
        process.exitCode = 1;
        lines.close();
        process.stdin.destroy();
      });
    } else {
      const decision = decisionSchema.parse(message);
      if (!pending || decision.approvalId !== pending.approval.id) throw new Error("Approval is not pending or its ID is stale.");
      const current = pending;
      pending = undefined;
      current.resolve(decision.approved);
    }
  } catch (error) {
    send({ type: "protocol_error", message: error instanceof Error ? error.message : String(error) });
  }
});
lines.on("close", () => {
  if (pending) {
    pending.resolve(false);
    pending = undefined;
  }
});
