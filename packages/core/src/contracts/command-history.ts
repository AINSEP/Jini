import type { JsonValue } from '../primitives/json.js';

interface CommandIdentity {
  /** Stable host operation identity, never an authorization grant. */
  readonly id: string;
  readonly actor: string;
  readonly label: string;
}

export type CommandHistoryStep<Payload = JsonValue> = CommandIdentity & (
  | { readonly undo: Payload; readonly redo: Payload; readonly reason?: never }
  | { readonly reason: 'irreversible' | 'unverified'; readonly undo?: never; readonly redo?: never }
);

/** Called only for a committed host action. A host may append in its own domain transaction. */
export interface CommandHistoryRecorder<Payload = JsonValue> {
  record(input: { scope: string; checkpointId: string; step: CommandHistoryStep<Payload> }):
    Promise<{ status: 'recorded' | 'duplicate' | 'stale' }>;
}
