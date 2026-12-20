import { expectTypeOf, it } from 'vitest';
import { createCommandHistoryRecorder, commandHistorySizeBytes, type CommandHistory, type CommandHistoryLimits, type CommandHistoryPort, type CommandHistoryRecorder, type CommandHistoryStep } from '../index.js';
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

it('carries host snapshots through append, record, persistence and undo/redo', () => {
  const port: CommandHistoryPort<HostSnapshot> = {
    load: async () => null,
    save: async ({ history, effect }) => {
      expectTypeOf(history).toEqualTypeOf<CommandHistory<HostSnapshot>>();
      expectTypeOf(effect?.value).toEqualTypeOf<HostSnapshot | undefined>();
      return true;
    },
  };
  const limits: CommandHistoryLimits<HostSnapshot> = {
    measureSize: history => {
      expectTypeOf(history).toEqualTypeOf<CommandHistory<HostSnapshot>>();
      return commandHistorySizeBytes(history);
    },
  };
  const persisted = createCommandHistoryRecorder({ port }, limits);
  const appender = createCommandHistoryRecorder<HostSnapshot>({}, limits);
  const defaultAppender = createCommandHistoryRecorder({});

  expectTypeOf(persisted).toExtend<CommandHistoryRecorder<HostSnapshot>>();
  expectTypeOf(persisted.record).parameter(0).toHaveProperty('step').toEqualTypeOf<CommandHistoryStep<HostSnapshot>>();
  expectTypeOf(appender.append).parameter(0).toHaveProperty('step').toEqualTypeOf<CommandHistoryStep<HostSnapshot>>();
  expectTypeOf(appender.append).returns.toEqualTypeOf<CommandHistory<HostSnapshot>>();
  expectTypeOf(defaultAppender.append).returns.toEqualTypeOf<CommandHistory<JsonValue>>();

  type Applied = { status: 'applied'; step: CommandHistoryStep<HostSnapshot> };
  expectTypeOf<Extract<Awaited<ReturnType<typeof persisted.undo>>, { status: 'applied' }>>().toEqualTypeOf<Applied>();
  expectTypeOf<Extract<Awaited<ReturnType<typeof persisted.redo>>, { status: 'applied' }>>().toEqualTypeOf<Applied>();
});
