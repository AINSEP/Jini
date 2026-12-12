import { expect, it } from 'vitest';
import { createBatchApprovalHandler, type ApprovalSteps } from '../approval.js';
import type { ToolExecutionContext } from '../tool-registry.js';

function fixture() {
  const events: string[] = [];
  let confirm = true;
  const steps: ApprovalSteps<string, string> = {
    prepare: async ({ ctx }) => {
      const id = (ctx.input as { id: string }).id;
      if (id === 'invalid') throw new Error('invalid target');
      events.push(`prepare:${id}`); return id;
    },
    describe: ({ prepared }) => ({ ask: true, description: prepared }),
    askHuman: async ({ description }) => { events.push(`ask:${description}`); return confirm ? { confirmed: true } : { confirmed: false, reason: 'declined' }; },
    run: async ({ prepared, confirmer }) => { events.push(`run:${prepared}:${confirmer.id}`); return prepared; },
    notConfirmed: ({ reason }) => ({ performed: false, reason }),
  };
  const handler = createBatchApprovalHandler({ steps, combineDescriptions: ({ descriptions }) => descriptions.join(',') });
  const ctx = (input: unknown): ToolExecutionContext => ({ input, executionId: 'exec', run: { id: 'run' }, principal: { id: 'owner' }, signal: new AbortController().signal });
  return { handler, ctx, events, decline: () => { confirm = false; } };
}

it('prepares the complete batch before one human approval, then executes the reviewed targets', async () => {
  const f = fixture();
  expect(await f.handler(f.ctx({ items: [{ id: 'a' }, { id: 'b' }] }))).toEqual({ batch: true, total: 2, results: ['a', 'b'] });
  expect(f.events).toEqual(['prepare:a', 'prepare:b', 'ask:a,b', 'run:a:owner', 'run:b:owner']);
});

it('preserves the scalar input and output contract', async () => {
  const f = fixture();
  expect(await f.handler(f.ctx({ id: 'a' }))).toBe('a');
  expect(f.events).toEqual(['prepare:a', 'ask:a', 'run:a:owner']);
});

it('cancellation denies the whole batch', async () => {
  const f = fixture(); f.decline();
  expect(await f.handler(f.ctx({ items: [{ id: 'a' }, { id: 'b' }] }))).toEqual({ performed: false, reason: 'declined' });
  expect(f.events).toEqual(['prepare:a', 'prepare:b', 'ask:a,b']);
});

it('a later invalid target prevents both approval and earlier effects', async () => {
  const f = fixture();
  await expect(f.handler(f.ctx({ items: [{ id: 'a' }, { id: 'invalid' }] }))).rejects.toThrow('invalid target');
  expect(f.events).toEqual(['prepare:a']);
});

for (const [input, message] of [
  [{ items: [] }, 'items must contain between 1 and 25 inputs.'],
  [{ items: 'a' }, 'items must contain between 1 and 25 inputs.'],
  [{ items: [null] }, 'input must be an object'],
  [{ items: [{ items: [{}] }] }, 'Nested items batches are not supported.'],
  [{ items: [{ id: 'a', site: 's' }, { site: 's', id: 'a' }] }, 'Duplicate batch inputs are not allowed.'],
  [{ items: Array.from({ length: 26 }, (_, id) => ({ id: String(id) })) }, 'items must contain between 1 and 25 inputs.'],
] as const) it(`refuses malformed/duplicate/over-cap inputs before preparation: ${JSON.stringify(input)}`, async () => {
  const f = fixture();
  await expect(f.handler(f.ctx(input))).rejects.toThrow(message);
  expect(f.events).toEqual([]);
});

it('accepts the exact batch cap and isolates the confirmed selection from caller mutation', async () => {
  const f = fixture();
  const input = { items: Array.from({ length: 25 }, (_, id) => ({ id: String(id) })) };
  const pending = f.handler(f.ctx(input));
  input.items[0]!.id = 'forged';
  const result = await pending as { results: string[] };
  expect(result.results).toEqual(Array.from({ length: 25 }, (_, id) => String(id)));
  expect(f.events.filter(event => event.startsWith('ask:'))).toHaveLength(1);
});

it('reports the completed effect and two abandoned entries when a batch aborts after the first run', async () => {
  const controller = new AbortController();
  const effects: string[] = [];
  const handler = createBatchApprovalHandler({
    steps: {
      prepare: async ({ ctx }) => (ctx.input as { id: string }).id,
      describe: ({ prepared }) => ({ ask: true, description: prepared }),
      askHuman: async () => ({ confirmed: true }),
      run: async ({ prepared }) => {
        effects.push(prepared);
        controller.abort();
        return { removed: prepared };
      },
      notConfirmed: ({ reason }) => ({ performed: false, reason }),
    },
    combineDescriptions: ({ descriptions }) => descriptions.join(','),
  });
  const result = await handler({ executionId: 'exec', run: { id: 'run' }, principal: { id: 'owner' },
    input: { items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, signal: controller.signal });
  expect(effects).toEqual(['a']);
  expect(result).toEqual({ batch: true, total: 3, results: [{ removed: 'a' }], abandoned: 2 });
});
