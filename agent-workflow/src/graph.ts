import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type { Ports } from "./ports.js";
import { WorkflowState } from "./state.js";
import { routeAfterChecks, routeAfterE2e, routeAfterTriage } from "./gates/routing.js";
import { createChecksNode } from "./nodes/checks.js";
import { createCodeNode } from "./nodes/code.js";
import { createContextNode, routeAfterContext } from "./nodes/context.js";
import {
  createCommitNode,
  createPublishGateNode,
  createPublishNode,
  finishNode,
  handoffNode,
  routeAfterCommit,
  routeAfterPublishGate,
} from "./nodes/delivery.js";
import { createE2eNode } from "./nodes/e2e.js";
import { createAuthorizeNode, createIntakeNode, createSpecNode, routeAfterAuthorize, routeAfterSpec } from "./nodes/planning.js";
import { createReadinessNode, routeAfterReadiness } from "./nodes/readiness.js";
import { createReviewNode, createTriageNode, REVIEWERS } from "./nodes/review.js";
import { timed } from "./nodes/timed.js";
import type { StageObserver, StateUpdate } from "./nodes/timed.js";
import type { WorkflowStateType } from "./state.js";
import { createPrepareNode } from "./nodes/workspace.js";

const reviewNode = (role: (typeof REVIEWERS)[number]) => `review_${role}`;

// Steps 1 and 2 of the delivery process on their own: read the ticket and decide whether it is ready,
// without planning or changing anything. Used by the `check` command.
export function buildReadinessGraph(ports: Ports) {
  return new StateGraph(WorkflowState)
    .addNode("intake", timed("intake", createIntakeNode(ports)))
    .addNode("gather_context", timed("gather_context", createContextNode(ports)))
    .addNode("check_readiness", timed("readiness", createReadinessNode(ports)))
    .addEdge(START, "intake")
    .addEdge("intake", "gather_context")
    .addConditionalEdges("gather_context", routeAfterContext, { end: END, write_spec: "check_readiness" })
    .addEdge("check_readiness", END)
    .compile();
}

export function buildGraph(ports: Ports, checkpointer: BaseCheckpointSaver = new MemorySaver(), onStage?: StageObserver) {
  const observe = (stage: string, node: (state: WorkflowStateType) => Promise<StateUpdate>) => timed(stage, node, onStage);
  return new StateGraph(WorkflowState)
    .addNode("intake", observe("intake", createIntakeNode(ports)))
    .addNode("gather_context", observe("gather_context", createContextNode(ports)))
    .addNode("check_readiness", observe("readiness", createReadinessNode(ports)))
    .addNode("write_spec", observe("write_spec", createSpecNode(ports)))
    .addNode("authorize", observe("authorize", createAuthorizeNode(ports)))
    .addNode("prepare", observe("prepare", createPrepareNode(ports)))
    .addNode("code", observe("code", createCodeNode(ports)))
    .addNode("checks", observe("checks", createChecksNode(ports)))
    .addNode(reviewNode("security"), observe("review_security", createReviewNode(ports, "security")))
    .addNode(reviewNode("quality"), observe("review_quality", createReviewNode(ports, "quality")))
    .addNode(reviewNode("frontend"), observe("review_frontend", createReviewNode(ports, "frontend")))
    .addNode("triage", observe("triage", createTriageNode(ports)))
    .addNode("run_e2e", observe("run_e2e", createE2eNode(ports)))
    .addNode("commit", observe("commit", createCommitNode(ports)))
    .addNode("publish_gate", observe("publish_gate", createPublishGateNode()))
    .addNode("publish", observe("publish", createPublishNode(ports)))
    .addNode("finish", observe("finish", finishNode))
    .addNode("handoff", observe("handoff", handoffNode))
    .addEdge(START, "intake")
    .addEdge("intake", "gather_context")
    .addConditionalEdges("gather_context", routeAfterContext, { end: END, write_spec: "check_readiness" })
    .addConditionalEdges("check_readiness", routeAfterReadiness, { end: END, write_spec: "write_spec" })
    .addConditionalEdges("write_spec", routeAfterSpec, { end: END, authorize: "authorize" })
    .addConditionalEdges("authorize", routeAfterAuthorize, { end: END, prepare: "prepare" })
    .addEdge("prepare", "code")
    .addEdge("code", "checks")
    // Returning several node names fans out; the reviewers run in parallel and join at triage.
    .addConditionalEdges("checks", (state) => {
      const next = routeAfterChecks(state);
      return next === "review" ? REVIEWERS.map(reviewNode) : next;
    })
    .addEdge(REVIEWERS.map(reviewNode), "triage")
    .addConditionalEdges("triage", (state) => routeAfterTriage(state, ports.repos), {
      code: "code",
      e2e: "run_e2e",
      commit: "commit",
      handoff: "handoff",
    })
    .addConditionalEdges("run_e2e", routeAfterE2e, { code: "code", commit: "commit", handoff: "handoff" })
    .addConditionalEdges("commit", routeAfterCommit, { end: END, publish_gate: "publish_gate" })
    .addConditionalEdges("publish_gate", routeAfterPublishGate, { publish: "publish", finish: "finish" })
    .addEdge("publish", "finish")
    .addEdge("finish", END)
    .addEdge("handoff", END)
    .compile({ checkpointer });
}
