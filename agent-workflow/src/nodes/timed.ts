import type { WorkflowStateType } from "../state.js";

export type StateUpdate = Partial<WorkflowStateType>;
export type StageObserver = (stage: string) => void;

// Records how long each stage took so every run leaves a timing ledger.
export const timed =
  (stage: string, run: (state: WorkflowStateType) => Promise<StateUpdate>, onStage?: StageObserver) =>
  async (state: WorkflowStateType): Promise<StateUpdate> => {
    onStage?.(stage);
    const started = Date.now();
    const update = await run(state);
    return { ...update, timings: [{ stage, ms: Date.now() - started }] };
  };
