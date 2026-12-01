import { describe, expect, it } from 'vitest';
import { RUN_PROTOCOL_VERSION } from '@jini-ai/protocol';
import { createGenUiEncoder } from '../gen-ui/encoder.js';

describe('internal gen-ui encoder', () => {
  it('createGenUiEncoder produces a working encoder end to end', () => {
    const encoder = createGenUiEncoder({ clock: { nowMs: () => Date.now() } });
    const result = encoder.encode({ event: {
        runId: 'run-1',
        eventId: 'e1',
        opaqueCursor: 'e1',
        protocolVersion: RUN_PROTOCOL_VERSION,
        ts: 0,
        kind: 'start',
        payload: { runId: 'run-1', contextRef: 'ctx-1' },
        durability: 'durable',
      }, runId: 'run-1' }, { now: () => 1 }
    );
    expect(result).toEqual({ kind: 'run.lifecycle', status: 'started', runId: 'run-1', ts: 1 });
  });
});
