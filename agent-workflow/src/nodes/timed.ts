import type { WorkflowStateType } from "../state.js";

export type StateUpdate = Partial<WorkflowStateType>;

// Records how long each stage took so every run leaves a timing ledger.
export const timed =
  (stage: string, run: (state: WorkflowStateType) => Promise<StateUpdate>) =>
  async (state: WorkflowStateType): Promise<StateUpdate> => {
    const started = Date.now();
    const update = await run(state);
    return { ...update, timings: [{ stage, ms: Date.now() - started }] };
  };
