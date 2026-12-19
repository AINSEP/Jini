export type RunState =
  | 'queued'
  | 'starting'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

const TERMINAL_RUN_STATES: readonly RunState[] = ['succeeded', 'failed', 'cancelled'];

export function isTerminalRunState({ state }: { state: RunState }, _optional: Record<string, never> = {}): boolean {
  return (TERMINAL_RUN_STATES as readonly string[]).includes(state);
}

export interface RunStatus {
  failure?: NonNullable<import('./errors.js').RunErrorPayload['failure']>;
  reason?: string;
  id: string;
  state: RunState;
  label?: string;
  detail?: string;
  startedAt?: number;
  updatedAt?: number;
  endedAt?: number;
}

/** A caller-supplied cancellation request; RunLifecycle ports translate this into subprocess signal delivery. */
export interface RunCancelRequest {
  runId: string;
  reason?: string;
}
