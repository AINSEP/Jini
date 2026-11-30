/** Shared, side-effect-free run lifecycle contract.
 * Owned by core so runtimes can use it without loading protocol validators.
 * `@jini-ai/protocol` retains its published names through re-exports.
 */
export const RUN_STATES = [
  'queued',
  'starting',
  'running',
  'succeeded',
  'failed',
  'cancelled',
] as const;

export type RunState = (typeof RUN_STATES)[number];

export const TERMINAL_RUN_STATES: readonly RunState[] = ['succeeded', 'failed', 'cancelled'];

export function isTerminalRunState({ state }: { state: RunState }, _optional: Record<string, never> = {}): boolean {
  return (TERMINAL_RUN_STATES as readonly string[]).includes(state);
}

export interface RunStatus {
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
