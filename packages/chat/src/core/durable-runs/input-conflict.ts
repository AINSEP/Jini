export const RUN_INPUT_CONFLICT = "This reply ID already belongs to a different request. Send it again as a new message.";
/** A reused reply id arrived with other input. `runId` is the run that keeps the id. */
export class RunInputConflictError extends Error {
  readonly code = "run_input_conflict";
  readonly runId: string;
  constructor({ runId }: { runId: string }) { super(RUN_INPUT_CONFLICT); this.runId = runId; }
}
