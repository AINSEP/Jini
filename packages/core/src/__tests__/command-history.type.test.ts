import { expectTypeOf, it } from 'vitest';
import type { CommandHistoryStep } from '../contracts/command-history.js';
import type { JsonValue } from '../primitives/json.js';

interface HostSnapshot {
  readonly revision: number;
  readonly savedAt: Date;
}

it('preserves typed host snapshots and defaults to JSON snapshots', () => {
  type HostStep = Extract<CommandHistoryStep<HostSnapshot>, { undo: unknown }>;
  type DefaultStep = Extract<CommandHistoryStep, { undo: unknown }>;

  expectTypeOf<HostStep['undo']>().toEqualTypeOf<HostSnapshot>();
  expectTypeOf<HostStep['redo']>().toEqualTypeOf<HostSnapshot>();
  expectTypeOf<DefaultStep['undo']>().toEqualTypeOf<JsonValue>();
  expectTypeOf<DefaultStep['redo']>().toEqualTypeOf<JsonValue>();
  expectTypeOf<Extract<CommandHistoryStep<HostSnapshot>, { reason: 'irreversible' | 'unverified' }>['undo']>()
    .toEqualTypeOf<undefined>();
});
